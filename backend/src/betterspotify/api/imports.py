"""Import endpoints (SPEC §3.2, §3.3, §3.11, appendix B "Import"): preview, job creation, retry, cancelling,
deleting and the archive."""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from betterspotify.api.playlists import publish_playlist
from betterspotify.config import Settings
from betterspotify.db import get_db
from betterspotify.downloader import Downloader
from betterspotify.errors import AppError
from betterspotify.events import CLIENT_ID_HEADER, Event, EventBus, publish_changed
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
from betterspotify.jobs import JobChanges, archive_done, cancel_job, delete_jobs, is_active
from betterspotify.models import ImportJob, ImportJobItem, Playlist, Track, User, utcnow
from betterspotify.player import PlayerHub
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
    """`mine` without the archive; `all` is the overview of an admin and has everything."""
    if scope == "all" and user.role != "admin":
        raise AppError(403, "forbidden", "Admin access required")
    statement = select(ImportJob).order_by(ImportJob.id.desc()).limit(100)
    if scope == "mine":
        statement = (
            select(ImportJob)
            .where(ImportJob.user_id == user.id, ImportJob.archived_at.is_(None))
            .order_by(ImportJob.id.desc())
        )
    return [job_out(job) for job in db.scalars(statement)]


def _publish_changes(request: Request, changes: JobChanges) -> None:
    bus: EventBus = request.app.state.events
    player: PlayerHub = request.app.state.player
    for track_id, youtube_id in changes.deleted_tracks:
        bus.publish(Event(type="track", data={"id": track_id, "youtube_id": youtube_id, "status": "deleted"}))
        player.track_deleted(track_id)
    for track in changes.tracks:
        bus.publish(
            Event(type="track", data={"id": track.id, "youtube_id": track.youtube_id, "status": track.status})
        )
    for playlist in changes.deleted_playlists:
        publish_playlist(request, playlist)
    for user_id in changes.owners:
        # Not private: admins see the jobs of all users.
        by = request.headers.get(CLIENT_ID_HEADER)
        bus.publish(Event(type="changed", data={"topic": "jobs", "by": by}, user_id=user_id))
        if changes.spotify_imports:
            publish_changed(request, "spotify_imports", user_id)


@router.get("/archive", response_model=list[JobOut])
def list_archive(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    limit: Annotated[int, Query(ge=1, le=10_000)] = 100,
) -> list[JobOut]:
    statement = (
        select(ImportJob)
        .where(ImportJob.user_id == user.id, ImportJob.archived_at.is_not(None))
        .order_by(ImportJob.id.desc())
        .limit(limit)
    )
    return [job_out(job) for job in db.scalars(statement)]


@router.post("/archive", status_code=204)
def archive_finished_jobs(
    request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)
) -> None:
    jobs = db.scalars(
        select(ImportJob).where(ImportJob.user_id == user.id, ImportJob.archived_at.is_(None))
    ).all()
    if archive_done(db, jobs, utcnow()):
        _publish_changes(request, JobChanges(owners={user.id}))


@router.delete("/archive", status_code=204)
def clear_archive(
    request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)
) -> None:
    jobs = db.scalars(
        select(ImportJob).where(ImportJob.user_id == user.id, ImportJob.archived_at.is_not(None))
    ).all()
    if jobs:
        _publish_changes(request, delete_jobs(db, _settings(request), jobs, user))


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _get_job(db: Session, job_id: int, user: User) -> ImportJob:
    job = db.scalar(
        select(ImportJob)
        .where(ImportJob.id == job_id)
        .options(selectinload(ImportJob.items).selectinload(ImportJobItem.track))
    )
    if job is None or (job.user_id != user.id and user.role != "admin"):
        raise AppError(404, "job_not_found", "Import not found")
    return job


@router.delete("/jobs/{job_id}", status_code=204)
def delete_import_job(
    job_id: int, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)
) -> None:
    """The songs of the job that were never loaded go with it, everything else stays (SPEC §3.11)."""
    _publish_changes(request, delete_jobs(db, _settings(request), [_get_job(db, job_id, user)], user))


@router.post("/jobs/{job_id}/cancel", response_model=JobDetailOut)
def cancel_import_job(
    job_id: int, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)
) -> JobDetailOut:
    job = _get_job(db, job_id, user)
    _publish_changes(request, cancel_job(db, _settings(request), job, user))
    worker: Worker = request.app.state.worker
    worker.wake()
    return job_detail_out(job)


@router.post("/jobs/{job_id}/archive", status_code=204)
def archive_import_job(
    job_id: int, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)
) -> None:
    """Also with failed songs: the user does not want to hear of them any more."""
    job = _get_job(db, job_id, user)
    if is_active(job):
        raise AppError(409, "job_active", "The import is still running")
    if job.archived_at is None:
        job.archived_at = utcnow()
        db.commit()
        _publish_changes(request, JobChanges(owners={job.user_id}))


@router.get("/jobs/{job_id}", response_model=JobDetailOut)
def get_import_job(
    job_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> JobDetailOut:
    job = _get_job(db, job_id, user)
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
    job = _get_job(db, job_id, user)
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
