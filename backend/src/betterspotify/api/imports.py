"""Import endpoints (SPEC §3.2, §3.3, appendix B "Import"): preview, job creation and job retry."""

from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.api.playlists import publish_playlist
from betterspotify.db import get_db
from betterspotify.downloader import Downloader
from betterspotify.errors import AppError
from betterspotify.events import Event, EventBus
from betterspotify.importer import (
    ImportRequest,
    JobDetailOut,
    JobOut,
    PreviewCache,
    PreviewOut,
    create_import,
    job_detail_out,
    job_out,
    preview,
    refresh_job,
)
from betterspotify.models import ImportJob, Playlist, Track, User
from betterspotify.security import current_user
from betterspotify.uploads import UPLOAD_JOB_URL
from betterspotify.worker import Worker

router = APIRouter(prefix="/api/import", tags=["import"])


def get_downloader(request: Request) -> Downloader:
    downloader: Downloader = request.app.state.downloader
    return downloader


def get_preview_cache(request: Request) -> PreviewCache:
    cache: PreviewCache = request.app.state.preview_cache
    return cache


class PreviewRequest(BaseModel):
    url: str
    mode: Literal["video", "playlist"] | None = None


@router.post("/preview", response_model=PreviewOut)
def import_preview(
    body: PreviewRequest,
    db: Session = Depends(get_db),
    downloader: Downloader = Depends(get_downloader),
    cache: PreviewCache = Depends(get_preview_cache),
    _user: User = Depends(current_user),
) -> PreviewOut:
    return preview(db, downloader, cache, body.url, body.mode)


def publish_import(
    request: Request, job: ImportJob, tracks: list[Track], user: User, playlist: Playlist | None = None
) -> None:
    """`playlist` is the one that was created or got the track."""
    bus: EventBus = request.app.state.events
    bus.publish(Event(type="job", data=job_out(job).model_dump(mode="json"), user_id=user.id))
    for track in tracks:
        bus.publish(
            Event(type="track", data={"id": track.id, "youtube_id": track.youtube_id, "status": track.status})
        )
    if playlist is not None:
        publish_playlist(request, playlist)
    worker: Worker = request.app.state.worker
    worker.wake()


@router.post("", response_model=JobDetailOut, status_code=201)
def create_import_job(
    body: ImportRequest,
    request: Request,
    db: Session = Depends(get_db),
    downloader: Downloader = Depends(get_downloader),
    cache: PreviewCache = Depends(get_preview_cache),
    user: User = Depends(current_user),
) -> JobDetailOut:
    job, tracks = create_import(db, downloader, cache, user, body)
    playlist_id = job.playlist_id or body.playlist_id
    playlist = db.get(Playlist, playlist_id) if playlist_id is not None else None
    publish_import(request, job, tracks, user, playlist)
    return job_detail_out(job)


@router.get("/jobs", response_model=list[JobOut])
def list_import_jobs(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    scope: Literal["mine", "all"] = "mine",
) -> list[JobOut]:
    if scope == "all" and user.role != "admin":
        raise AppError(403, "forbidden", "Admin access required")
    statement = select(ImportJob).order_by(ImportJob.id.desc()).limit(100)
    if scope == "mine":
        statement = statement.where(ImportJob.user_id == user.id)
    return [job_out(job) for job in db.scalars(statement)]


@router.get("/jobs/{job_id}", response_model=JobDetailOut)
def get_import_job(
    job_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> JobDetailOut:
    job = db.get(ImportJob, job_id)
    if job is None or (job.user_id != user.id and user.role != "admin"):
        raise AppError(404, "job_not_found", "Import not found")
    return job_detail_out(job)


@router.post("/jobs/{job_id}/retry", response_model=JobDetailOut)
def retry_import_job(
    job_id: int,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> JobDetailOut:
    """Re-queue the failed items of a job (SPEC §3.3, appendix B): a track that is failed again goes back
    to `pending` with its errors cleared, one that is no longer failed makes its item `reused`, and a
    deleted track keeps its item `failed`."""
    job = db.get(ImportJob, job_id)
    if job is None or (job.user_id != user.id and user.role != "admin"):
        raise AppError(404, "job_not_found", "Import not found")
    failed_items = [item for item in job.items if item.status == "failed"]
    if not failed_items:
        raise AppError(409, "nothing_to_retry", "No failed items to retry")
    reset_tracks: list[Track] = []
    for item in failed_items:
        track = db.get(Track, item.track_id) if item.track_id is not None else None
        if track is None:
            continue  # the track was deleted: the item stays failed
        # A track that an own file should take over is not failed itself: it still has its old audio.
        replacement = job.url == UPLOAD_JOB_URL and item.youtube_id != track.youtube_id
        if track.status == "failed" or replacement:
            if track.status == "failed":
                track.status = "pending"
                track.error_code = None
                track.error = None
            item.status = "queued"
            item.attempts = 0
            item.next_attempt_at = None
            item.error_code = None
            item.error = None
            reset_tracks.append(track)
        else:
            item.status = "reused"
    refresh_job(job)
    db.commit()
    bus: EventBus = request.app.state.events
    bus.publish(Event(type="job", data=job_out(job).model_dump(mode="json"), user_id=job.user_id))
    for track in reset_tracks:
        bus.publish(
            Event(type="track", data={"id": track.id, "youtube_id": track.youtube_id, "status": track.status})
        )
    worker: Worker = request.app.state.worker
    worker.wake()
    return job_detail_out(job)
