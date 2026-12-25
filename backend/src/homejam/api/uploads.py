"""Own music files: upload, list of waiting files, import."""

import errno
import secrets
from collections.abc import Iterator
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from starlette.requests import ClientDisconnect

from homejam import paths
from homejam.api.imports import publish_import
from homejam.api.tracks import MAX_ID, TrackPatch
from homejam.config import Settings
from homejam.db import get_db
from homejam.errors import AppError
from homejam.events import publish_changed
from homejam.importer import JobDetailOut, job_detail_out
from homejam.models import Track, Upload, User
from homejam.ratelimit import too_many_attempts
from homejam.schemas import ApiModel, SourceAudio, UtcDateTime
from homejam.security import MAX_LIST_BYTES, LoginFirstRoute, current_session, current_user
from homejam.uploads import (
    MAX_FILE_BYTES,
    LibrarySongs,
    add_upload,
    delete_unneeded,
    import_uploads,
    waiting_uploads,
)
from homejam.visibility import wants_private

router = APIRouter(prefix="/api/uploads", tags=["uploads"], route_class=LoginFirstRoute)

WRITE_SIZE = 1024 * 1024
MAX_DECISIONS = 10_000


class ExistingSongOut(BaseModel):
    id: int
    youtube_id: str
    source_audio: SourceAudio | None
    stream_codec: str | None
    stream_bitrate_kbps: int | None
    recording_id: str | None
    title: str
    artist: str
    album: str | None
    duration_s: int | None
    uploaded: bool
    private: bool


class UploadOut(ApiModel):
    id: int
    source_id: str
    source_audio: SourceAudio | None
    recording_id: str | None
    auto_private: bool | None
    file_name: str
    file_size: int
    title: str
    artist: str
    album: str | None
    year: int | None
    duration_s: int
    created_at: UtcDateTime
    existing_track: ExistingSongOut | None = None


class UploadImportRequest(BaseModel):
    private: bool | None = None  # None: the default of the user
    # What happens to files whose song is already there, see `import_uploads`.
    replace: list[int] = Field(default_factory=list, max_length=MAX_DECISIONS)
    keep: list[int] = Field(default_factory=list, max_length=MAX_DECISIONS)
    skip: list[int] = Field(default_factory=list, max_length=MAX_DECISIONS)
    # Only these files; everything else keeps waiting. None: all.
    only: list[int] | None = Field(default=None, max_length=MAX_DECISIONS)


class UploadImportOut(BaseModel):
    job: JobDetailOut | None
    waiting: int


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def existing_out(track: Track) -> ExistingSongOut:
    return ExistingSongOut(
        id=track.id,
        youtube_id=track.youtube_id,
        source_audio=SourceAudio.model_validate(track.source_audio) if track.source_audio else None,
        stream_codec=track.codec,
        stream_bitrate_kbps=track.bitrate,
        recording_id=track.recording_id,
        title=track.title,
        artist=track.artist.name,
        album=track.album.title if track.album is not None else None,
        duration_s=track.duration_s,
        uploaded=track.uploaded,
        private=track.private_to is not None,
    )


def _upload_outs(db: Session, user_id: int, uploads: list[Upload]) -> list[UploadOut]:
    songs = LibrarySongs(db, user_id, uploads)
    result = []
    for upload in uploads:
        out = UploadOut.model_validate(upload)
        track = songs.find(upload)
        # A failed download has no audio: the file is simply its new source.
        if track is not None and track.status != "failed":
            out.existing_track = existing_out(track)
        result.append(out)
    return result


def upload_slot(request: Request) -> Iterator[None]:
    slots = request.app.state.upload_slots
    if not slots.acquire(blocking=False):
        raise too_many_attempts()
    try:
        yield
    finally:
        slots.release()


async def receive_body(request: Request, target: Path, max_bytes: int) -> None:
    """Write the request body to `target` piece by piece; it never lies in memory as a whole."""
    too_large = AppError(413, "too_large", f"At most {max_bytes} bytes per file")
    settings = _settings(request)
    length = request.headers.get("content-length", "0")
    if not length.isdecimal() or len(length) > 20 or int(length) > max_bytes:
        raise too_large
    if not paths.has_space(settings, int(length)):
        raise AppError(507, "storage_full", "No space left on the server")
    received = 0
    buffer = bytearray()
    try:
        with target.open("xb") as file:

            def flush() -> None:
                # Check again for chunked and concurrent transfers.
                if not paths.has_space(settings, len(buffer)):
                    raise AppError(507, "storage_full", "No space left on the server")
                file.write(buffer)
                buffer.clear()

            async for chunk in request.stream():
                received += len(chunk)
                if received > max_bytes:
                    raise too_large
                buffer += chunk
                if len(buffer) >= WRITE_SIZE:
                    await run_in_threadpool(flush)
            if buffer:
                await run_in_threadpool(flush)
    except ClientDisconnect as exc:
        raise AppError(400, "bad_request", "The upload was cancelled") from exc
    except OSError as exc:
        if exc.errno == errno.ENOSPC:
            raise AppError(507, "storage_full", "No space left on the server") from exc
        raise


# `receive_body` has the real limit; it reads the body only after the login was checked.
@router.post("", response_model=UploadOut, status_code=201, max_body_size=2 * MAX_FILE_BYTES)
async def upload_file(
    request: Request,
    file_name: Annotated[str, Query(min_length=1, max_length=255)],
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    _slot: None = Depends(upload_slot),
) -> UploadOut:
    """The body is the file itself, without a form around it."""
    settings = _settings(request)
    user_id = user.id
    # A large file takes minutes; it must not keep a database connection for that long.
    db.close()
    temporary = paths.tmp_dir(settings) / f"upload-{secrets.token_hex(8)}"

    def store() -> UploadOut:
        with request.app.state.sessionmaker() as session:
            # Check for logout or revocation before accepting a long upload.
            current_session(request, session)
            upload = add_upload(session, settings, user_id, temporary, file_name)
            return _upload_outs(session, user_id, [upload])[0]

    try:
        await receive_body(request, temporary, MAX_FILE_BYTES)
        out = await run_in_threadpool(store)
    finally:
        temporary.unlink(missing_ok=True)
    publish_changed(request, "uploads", user_id)
    return out


@router.get("", response_model=list[UploadOut])
def list_uploads(
    automatic: bool = False, db: Session = Depends(get_db), user: User = Depends(current_user)
) -> list[UploadOut]:
    return _upload_outs(db, user.id, waiting_uploads(db, user.id, automatic=automatic))


def _own_upload(
    upload_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> Upload:
    upload = db.get(Upload, upload_id) if 0 <= upload_id <= MAX_ID else None
    if upload is None or upload.user_id != user.id:
        raise AppError(404, "upload_not_found", "Upload not found")
    return upload


@router.patch("/{upload_id}", response_model=UploadOut)
def update_upload(
    body: TrackPatch,
    request: Request,
    upload: Upload = Depends(_own_upload),
    db: Session = Depends(get_db),
) -> UploadOut:
    """Correct title, artist, album or year before the import; the library is compared again."""
    for name in body.model_fields_set:
        setattr(upload, name, getattr(body, name))
    if upload.album_artist == upload.artist:
        upload.album_artist = None
    db.commit()
    publish_changed(request, "uploads", upload.user_id)
    return _upload_outs(db, upload.user_id, [upload])[0]


@router.delete("", status_code=204)
def delete_uploads(
    request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)
) -> None:
    uploads = waiting_uploads(db, user.id)
    for upload in uploads:
        db.delete(upload)
    db.commit()
    delete_unneeded(db, _settings(request), [upload.source_id for upload in uploads])
    publish_changed(request, "uploads", user.id)


@router.delete("/{upload_id}", status_code=204)
def delete_upload(
    request: Request, upload: Upload = Depends(_own_upload), db: Session = Depends(get_db)
) -> None:
    user_id, source_id = upload.user_id, upload.source_id
    db.delete(upload)
    db.commit()
    delete_unneeded(db, _settings(request), [source_id])
    publish_changed(request, "uploads", user_id)


@router.post("/import", response_model=UploadImportOut, max_body_size=MAX_LIST_BYTES)
def import_waiting(
    body: UploadImportRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> UploadImportOut:
    only = None
    if body.only is not None:
        ids = set(body.only)
        only = [upload for upload in waiting_uploads(db, user.id) if upload.id in ids]
    result = import_uploads(
        db,
        _settings(request),
        user,
        only=only,
        private=wants_private(user, body.private),
        replace=set(body.replace),
        skip=set(body.skip),
        keep=set(body.keep),
    )
    if result.job is not None:
        publish_import(request, result.job, result.tracks)
    publish_changed(request, "uploads", user.id)
    return UploadImportOut(
        job=job_detail_out(result.job) if result.job is not None else None, waiting=result.waiting
    )
