"""Poll operator-selected inputs in a thread. Import only our own new files, never a user's waiting batch."""

import asyncio
import hashlib
import logging
import os
import stat
import subprocess
import tempfile
import threading
import time
import wave
from pathlib import Path
from typing import Literal

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from homejam import cds, media, paths
from homejam.config import Settings
from homejam.db import begin_write
from homejam.errors import AppError
from homejam.events import EventPublisher, changed, track_event
from homejam.importer import job_event
from homejam.models import ScanEntry, Upload, User, utcnow
from homejam.musicbrainz import MusicBrainz
from homejam.schemas import UtcDateTime
from homejam.uploads import MAX_FILE_BYTES, add_upload, import_uploads
from homejam.worker import Worker

logger = logging.getLogger(__name__)
_EXTENSIONS = frozenset(
    [
        ".aac",
        ".aif",
        ".aiff",
        ".alac",
        ".ape",
        ".caf",
        ".dsf",
        ".flac",
        ".m4a",
        ".m4b",
        ".mka",
        ".mp3",
        ".mp4",
        ".mpc",
        ".oga",
        ".ogg",
        ".opus",
        ".tta",
        ".wav",
        ".webm",
        ".wma",
        ".wv",
    ]
)


class ScanStatus(BaseModel):
    folder: bool
    drive: bool
    private: bool
    scanning: bool = False
    last_scan: UtcDateTime | None = None
    skipped: int = 0
    disc: Literal["idle", "reading", "done", "error"] = "idle"
    track: int = 0
    total: int = 0


class Scanner:
    def __init__(
        self,
        settings: Settings,
        sessions: sessionmaker[Session],
        events: EventPublisher,
        worker: Worker,
        music: MusicBrainz,
    ) -> None:
        self.settings = settings
        self.sessions = sessions
        self.events = events
        self.worker = worker
        self.music = music
        self.stop = threading.Event()
        self.status = ScanStatus(
            folder=bool(settings.import_folder),
            drive=bool(settings.cd_device),
            private=settings.import_private,
        )

    @property
    def enabled(self) -> bool:
        return (self.status.drive or self.status.folder) and self.settings.import_user_id is not None

    async def run(self) -> None:
        if not self.enabled:
            if self.status.folder or self.status.drive:
                logger.warning("Set IMPORT_USER_ID to enable automatic imports")
            return
        try:
            while True:
                try:
                    await asyncio.to_thread(self.scan)
                except Exception:
                    logger.exception("Automatic import failed")
                await asyncio.sleep(self.settings.import_scan_seconds)
        finally:
            self.stop.set()

    def scan(self) -> None:
        owner = self.settings.import_user_id
        if not owner:
            return
        with self.sessions() as db:
            if db.get(User, owner) is None:
                logger.warning("Automatic import user not found")
                return
            # One query for the entire tree. A scan with no changes needs no sessions per song.
            known = {
                key: signature
                for key, signature in db.execute(
                    select(ScanEntry.key, ScanEntry.signature).where(ScanEntry.user_id == owner)
                )
            }
        self.status.scanning = True
        self.status.skipped = 0
        try:
            if self.settings.cd_device:
                try:
                    self._disc(owner, self.settings.cd_device, known)
                except (
                    OSError,
                    ValueError,
                    EOFError,
                    wave.Error,
                    media.MediaError,
                    AppError,
                    subprocess.TimeoutExpired,
                ):
                    self.status.disc = "error"
                    logger.warning("CD import failed, check the device and cdparanoia")
            if self.settings.import_folder:
                self._folder(owner, self.settings.import_folder, known)
        finally:
            self.status.last_scan = utcnow()
            self.status.scanning = False

    def _accept(self, owner: int, key: str, signature: str, file: Path, name: str) -> None:
        if self.stop.is_set():
            return
        private = self.settings.import_private
        with self.sessions() as db:
            user = db.get(User, owner)
            if user is None:
                return
            try:
                upload = add_upload(db, self.settings, owner, file, name, auto_private=private)
            except AppError as exc:
                if exc.code != "already_in_library":
                    raise
            else:
                # add_upload committed. A concurrent review might have already consumed the file.
                source_id = upload.source_id
                begin_write(db)
                current = db.get(Upload, upload.id, populate_existing=True)
                if (
                    current
                    and current.user_id == owner
                    and current.source_id == source_id
                    and current.auto_private is not None
                ):
                    result = import_uploads(
                        db, self.settings, user, only=current, private=current.auto_private
                    )
                    if result.job:
                        self.events.publish(job_event(result.job))
                        for track in result.tracks:
                            self.events.publish(track_event(track))
                        self.worker.wake()
                    self.events.publish(changed("uploads", owner))
            db.merge(ScanEntry(user_id=owner, key=key, signature=signature))
            db.commit()

    def _folder(self, owner: int, root: Path, known: dict[str, str]) -> None:
        data = self.settings.data_dir.resolve()
        if not root.is_absolute() or not root.is_dir() or root.resolve() != root or root.is_relative_to(data):
            self.status.skipped += 1
            return
        root = root.resolve()

        def failed(_: OSError) -> None:
            self.status.skipped += 1

        # No symlink traversal, including in ancestors. Open relative to a pinned directory descriptor.
        for directory, dirs, names, fd in os.fwalk(root, onerror=failed, follow_symlinks=False):
            dirs[:] = [d for d in dirs if not d.startswith(".") and Path(directory, d) != data]
            for name in sorted(names):
                if self.stop.is_set():
                    return
                if name.startswith(".") or Path(name).suffix.lower() not in _EXTENSIONS:
                    continue
                try:
                    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    if not stat.S_ISREG(info.st_mode) or info.st_mtime > time.time() - 5:
                        continue
                    key = hashlib.sha256(os.fsencode(Path(directory, name))).hexdigest()
                    signature = f"{info.st_ino}:{info.st_size}:{info.st_mtime_ns}"
                    if known.get(key) == signature:
                        continue
                    if not 0 < info.st_size <= MAX_FILE_BYTES or not paths.has_space(
                        self.settings, info.st_size
                    ):
                        self.status.skipped += 1
                        continue
                    with tempfile.TemporaryDirectory(dir=paths.tmp_dir(self.settings)) as tmp:
                        target = Path(tmp, "incoming")
                        handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
                        with os.fdopen(handle, "rb") as source, target.open("xb") as dest:
                            if not os.path.samestat(info, os.fstat(handle)):
                                continue
                            left = info.st_size
                            while left and not self.stop.is_set():
                                chunk = source.read(min(left, 1024**2))
                                if not chunk:
                                    break
                                if not paths.has_space(self.settings, len(chunk)):
                                    raise OSError("Not enough space for import")
                                dest.write(chunk)
                                left -= len(chunk)
                            if left or os.fstat(handle).st_mtime_ns != info.st_mtime_ns:
                                continue
                        self._accept(owner, key, signature, target, name)
                except (OSError, AppError):
                    self.status.skipped += 1

    def _disc(self, owner: int, device: Path, known: dict[str, str]) -> None:
        if not device.is_block_device():
            raise OSError("No CD drive")
        disc = cds.query(device)
        if not disc:
            self.status.disc = "idle"
            self.status.total = self.status.track = 0
            return
        self.status.total = len(disc.sectors)
        self.status.disc = "reading"
        album = None
        failed = False
        for number, length in enumerate(disc.sectors, 1):
            if self.stop.is_set():
                return
            self.status.track = number
            key = f"cd:{disc.id}:{number}"
            if known.get(key) == disc.id:
                continue
            if album is None:
                album = []
                if self.settings.cd_musicbrainz:
                    try:
                        album = self.music.disc(disc.id, self.status.total)
                    except AppError:
                        logger.warning("Could not identify the CD, importing by track number")
            tags = (
                album[number - 1]
                if album
                else {
                    "title": f"Track {number:02d} ({disc.id[:8]})",
                    "album": f"Audio CD {disc.id[:8]}",
                }
            )
            if not paths.has_space(self.settings, 2 * length * 2352):
                raise OSError("No space for the next track")
            with tempfile.TemporaryDirectory(dir=paths.tmp_dir(self.settings)) as tmp:
                try:
                    file = cds.read_track(device, Path(tmp), number, length, tags, self.stop)
                except (OSError, EOFError, wave.Error, media.MediaError):
                    if self.stop.is_set() or cds.query(device) != disc:
                        raise
                    # A scratch should not prevent later tracks from being read.
                    failed = True
                    logger.warning("CD track %s failed verification", number)
                    continue
                if cds.query(device) != disc:
                    raise OSError("Disc changed during read")
                self._accept(owner, key, disc.id, file, file.name)
        self.status.disc = "error" if failed else "done"
