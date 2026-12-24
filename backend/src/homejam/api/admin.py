"""Admin API: stats, yt-dlp update and cookies.txt."""

import asyncio
import os
import shutil
import tempfile
from collections.abc import Callable
from pathlib import Path

from fastapi import APIRouter, Depends, File, Request, UploadFile
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from homejam import downloader
from homejam.config import Settings
from homejam.db import get_db
from homejam.errors import AppError
from homejam.models import (
    ImportJob,
    ServerState,
    Track,
    User,
    get_server_state,
    set_server_state,
    utcnow,
)
from homejam.security import LoginFirstRoute, require_admin
from homejam.worker import Worker
from homejam.ytdlp_admin import RestartController, UpgradeResult, upgrade_ytdlp

router = APIRouter(prefix="/api/admin", tags=["admin"], route_class=LoginFirstRoute)

# 1 MB cookies.txt; one byte more means the upload is too large.
MAX_COOKIES_BYTES = 1024 * 1024
_COOKIE_FILE_HEADERS = ("# Netscape HTTP Cookie File", "# HTTP Cookie File")


class TrackCounts(BaseModel):
    total: int
    ready: int
    failed: int
    pending: int


class StorageStats(BaseModel):
    audio_bytes: int
    covers_bytes: int
    db_bytes: int
    backups_bytes: int
    disk_free_bytes: int
    disk_total_bytes: int


class YtDlpStats(BaseModel):
    version: str
    updates_enabled: bool
    last_check_at: str | None
    last_update_at: str | None
    restart_pending: bool


class CookiesStats(BaseModel):
    present: bool
    uploaded_at: str | None


class ConfigStats(BaseModel):
    max_parallel_downloads: int
    public_url: str


class StatsOut(BaseModel):
    tracks: TrackCounts
    users: int
    storage: StorageStats
    ytdlp: YtDlpStats
    last_download_success_at: str | None
    last_backup_at: str | None
    cookies: CookiesStats
    config: ConfigStats
    jobs_active: int


class UpdateResponse(BaseModel):
    old_version: str
    new_version: str
    restart_pending: bool


def get_restart(request: Request) -> RestartController:
    restart: RestartController = request.app.state.restart
    return restart


def get_upgrader() -> Callable[[], UpgradeResult]:
    """Indirection so tests can replace the real upgrade (they never run `uv pip install`)."""
    return upgrade_ytdlp


def _dir_bytes(path: Path) -> int:
    """Recursive size of every file under `path` (0 when the directory does not exist)."""
    total = 0
    stack = [path]
    while stack:
        current = stack.pop()
        try:
            entries = list(os.scandir(current))
        except FileNotFoundError:
            continue
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                stack.append(Path(entry.path))
            elif entry.is_file(follow_symlinks=False):
                total += entry.stat(follow_symlinks=False).st_size
    return total


def _db_bytes(settings: Settings) -> int:
    total = 0
    for suffix in ("", "-wal", "-shm"):
        candidate = settings.db_path.with_name(settings.db_path.name + suffix)
        if candidate.is_file():
            total += candidate.stat().st_size
    return total


@router.get("/stats", response_model=StatsOut)
def get_stats(
    request: Request,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
) -> StatsOut:
    settings: Settings = request.app.state.settings
    restart: RestartController = request.app.state.restart
    total = db.scalar(select(func.count(Track.id))) or 0
    ready = db.scalar(select(func.count(Track.id)).where(Track.status == "ready")) or 0
    failed = db.scalar(select(func.count(Track.id)).where(Track.status == "failed")) or 0
    pending = (
        db.scalar(
            select(func.count(Track.id)).where(Track.status.in_(("pending", "downloading", "processing")))
        )
        or 0
    )
    jobs_active = (
        db.scalar(select(func.count(ImportJob.id)).where(ImportJob.status.in_(("queued", "running")))) or 0
    )
    disk = shutil.disk_usage(settings.data_dir)
    return StatsOut(
        tracks=TrackCounts(total=total, ready=ready, failed=failed, pending=pending),
        users=db.scalar(select(func.count(User.id))) or 0,
        storage=StorageStats(
            audio_bytes=_dir_bytes(settings.audio_dir),
            covers_bytes=_dir_bytes(settings.covers_dir),
            db_bytes=_db_bytes(settings),
            backups_bytes=_dir_bytes(settings.backups_dir),
            disk_free_bytes=disk.free,
            disk_total_bytes=disk.total,
        ),
        ytdlp=YtDlpStats(
            version=downloader.ytdlp_version(),
            updates_enabled=settings.ytdlp_updates,
            last_check_at=get_server_state(db, "ytdlp_last_check_at"),
            last_update_at=get_server_state(db, "ytdlp_last_update_at"),
            restart_pending=restart.pending,
        ),
        last_download_success_at=get_server_state(db, "last_download_success_at"),
        last_backup_at=get_server_state(db, "last_backup_at"),
        cookies=CookiesStats(
            present=settings.cookies_path.is_file(),
            uploaded_at=get_server_state(db, "cookies_uploaded_at"),
        ),
        config=ConfigStats(
            max_parallel_downloads=settings.max_parallel_downloads, public_url=settings.public_url
        ),
        jobs_active=jobs_active,
    )


@router.post("/ytdlp/update", response_model=UpdateResponse)
def update_ytdlp(
    request: Request,
    db: Session = Depends(get_db),
    restart: RestartController = Depends(get_restart),
    upgrader: Callable[[], UpgradeResult] = Depends(get_upgrader),
    _admin: User = Depends(require_admin),
) -> UpdateResponse:
    """Upgrade yt-dlp in place; when the version changed, request the graceful self-restart."""
    if not request.app.state.settings.ytdlp_updates:
        raise AppError(403, "forbidden", "Update yt-dlp with the server")
    set_server_state(db, "ytdlp_last_check_at", utcnow().isoformat())
    db.commit()
    result = upgrader()
    if result.changed:
        set_server_state(db, "ytdlp_last_update_at", utcnow().isoformat())
        restart.request()
        db.commit()
    return UpdateResponse(
        old_version=result.old_version,
        new_version=result.new_version,
        restart_pending=restart.pending,
    )


async def _read_cookies(file: UploadFile) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while chunk := await file.read(64 * 1024):
        chunks.append(chunk)
        total += len(chunk)
        if total > MAX_COOKIES_BYTES:
            raise AppError(413, "too_large", "cookies.txt must be at most 1 MB")
    return b"".join(chunks)


def _first_nonempty_line(data: bytes) -> str:
    text = data.decode("utf-8", errors="replace")
    for line in text.splitlines():
        if line.strip():
            return line.strip()
    return ""


def _write_atomic(path: Path, data: bytes) -> None:
    """Write `data` to `path` with mode 0600 via a temp file in the same directory."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=".cookies-", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fchmod(handle.fileno(), 0o600)
        os.replace(tmp_name, path)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise


@router.put("/cookies", status_code=204, max_body_size=2 * MAX_COOKIES_BYTES)
async def upload_cookies(
    request: Request,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
) -> None:
    settings: Settings = request.app.state.settings
    data = await _read_cookies(file)
    if _first_nonempty_line(data) not in _COOKIE_FILE_HEADERS:
        raise AppError(
            400, "invalid_cookies", "First line must be '# Netscape HTTP Cookie File' or '# HTTP Cookie File'"
        )
    _write_atomic(settings.cookies_path, data)
    set_server_state(db, "cookies_uploaded_at", utcnow().isoformat())
    db.commit()
    worker: Worker = request.app.state.worker
    await asyncio.to_thread(worker.release_brake)


@router.delete("/cookies", status_code=204)
def delete_cookies(
    request: Request,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
) -> None:
    settings: Settings = request.app.state.settings
    settings.cookies_path.unlink(missing_ok=True)
    row = db.get(ServerState, "cookies_uploaded_at")
    if row is not None:
        db.delete(row)
    db.commit()
