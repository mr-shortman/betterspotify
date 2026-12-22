"""What users do with their import jobs: cancel, delete, archive.

Songs that were never loaded go together with the job that should have loaded them, unless another job still
needs them. Loaded songs always stay."""

from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from betterspotify import catalog, paths
from betterspotify.config import Settings
from betterspotify.errors import AppError
from betterspotify.importer import refresh_job
from betterspotify.models import (
    CANCELLED,
    ImportJob,
    ImportJobItem,
    PlayHistory,
    Playlist,
    PlaylistTrack,
    SpotifyImport,
    Track,
    User,
    utcnow,
)
from betterspotify.uploads import LibrarySongs, Song


@dataclass
class JobChanges:
    """What the clients have to hear after a job was cancelled or deleted."""

    owners: set[int] = field(default_factory=set)
    deleted_tracks: list[tuple[int, str, int | None]] = field(
        default_factory=list
    )  # id, YouTube id, private_to
    tracks: list[Track] = field(default_factory=list)  # with a new status
    deleted_playlists: list[Playlist] = field(default_factory=list)
    spotify_imports: bool = False


def is_active(job: ImportJob) -> bool:
    return job.status in ("queued", "running")


def _needed_by_others(db: Session, track: Track, job_ids: Collection[int]) -> list[ImportJobItem]:
    statement = select(ImportJobItem).where(
        ImportJobItem.track_id == track.id,
        ImportJobItem.job_id.not_in(job_ids),
        ImportJobItem.status != "skipped",
    )
    return list(db.scalars(statement.order_by(ImportJobItem.id)))


def _may_delete(db: Session, track: Track, user: User) -> bool:
    """A song that was played had audio once: its source was replaced, so it is worth keeping."""
    if user.role != "admin" and track.added_by != user.id:
        return False
    return db.scalar(select(PlayHistory.id).where(PlayHistory.track_id == track.id).limit(1)) is None


def _delete_tracks(
    db: Session, settings: Settings, jobs: Sequence[ImportJob], tracks: Sequence[Track], changes: JobChanges
) -> None:
    """Also deletes a playlist that one of the jobs created and that has no songs left without them."""
    if not tracks:
        return
    ids = {track.id for track in tracks}
    playlist_ids = {job.playlist_id for job in jobs if job.type == "playlist" and job.playlist_id is not None}
    emptied = [
        playlist
        for playlist in db.scalars(select(Playlist).where(Playlist.id.in_(playlist_ids)))
        if (entries := _track_ids(db, playlist)) and entries <= ids
    ]
    changes.deleted_tracks += [(track.id, track.youtube_id, track.private_to) for track in tracks]
    catalog.delete_tracks(db, settings, tracks)
    for playlist in emptied:
        if playlist.cover_path is not None:
            paths.absolute(settings, playlist.cover_path).unlink(missing_ok=True)
        db.delete(playlist)
    for job in jobs:
        if any(job.playlist_id == playlist.id for playlist in emptied):
            job.playlist_id = None
    changes.deleted_playlists += emptied


def _track_ids(db: Session, playlist: Playlist) -> set[int]:
    return set(db.scalars(select(PlaylistTrack.track_id).where(PlaylistTrack.playlist_id == playlist.id)))


def cancel_job(db: Session, settings: Settings, job: ImportJob, user: User) -> JobChanges:
    """Skip everything that is not loaded yet. The worker notices it at the next progress of a running
    download; what it is already converting is finished. Commits."""
    # First the write: from here on neither the worker nor another request changes the items.
    cancelled = db.scalars(
        update(ImportJobItem)
        .where(ImportJobItem.job_id == job.id, ImportJobItem.status.in_(("queued", "downloading")))
        .values(status="skipped", error_code=CANCELLED, error=None, progress=0.0, next_attempt_at=None)
        .returning(ImportJobItem.id)
        .execution_options(synchronize_session=False)
    ).all()
    if not cancelled:
        db.rollback()
        raise AppError(409, "nothing_to_cancel", "Nothing is loading any more")
    db.expire_all()
    changes = JobChanges(owners={job.user_id})
    unwanted: list[Track] = []
    for item in job.items:
        track = item.track
        if item.id not in cancelled or track is None:
            continue
        if track.file_path is not None:
            # An own file should have replaced its audio.
            if track.status == "downloading":
                track.status = "ready"
                changes.tracks.append(track)
            continue
        others = _needed_by_others(db, track, {job.id})
        waiting = next((other for other in others if other.status == "reused"), None)
        failed = next((other for other in others if other.status == "failed"), None)
        if waiting is not None:
            # The other import relied on this one: now it loads the song itself.
            waiting.status = "queued"
            track.status = "pending"
            other_job = db.get_one(ImportJob, waiting.job_id)
            db.flush()
            refresh_job(other_job)
            changes.owners.add(other_job.user_id)
        elif failed is None and not others and _may_delete(db, track, user):
            unwanted.append(track)
            continue
        else:
            track.status = "failed"
            track.error_code = failed.error_code if failed is not None else CANCELLED
            track.error = failed.error if failed is not None else None
        changes.tracks.append(track)

    unwanted_ids = {track.id for track in unwanted}
    for item in job.items:
        if item.track_id not in unwanted_ids:
            continue
        item.track = None
        if item.status == "reused":  # the same song twice in one playlist
            item.status = "skipped"
            item.error_code = CANCELLED
    db.flush()
    _delete_tracks(db, settings, [job], unwanted, changes)
    db.flush()
    refresh_job(job)
    if not is_active(job) and job.unresolved == 0:
        job.archived_at = utcnow()
    db.commit()
    return changes


def delete_jobs(db: Session, settings: Settings, jobs: Sequence[ImportJob], user: User) -> JobChanges:
    """Delete finished jobs with their Spotify imports and the songs that failed and were never loaded.
    Commits."""
    if any(is_active(job) for job in jobs):
        raise AppError(409, "job_active", "The import is still running")
    job_ids = [job.id for job in jobs]
    changes = JobChanges(owners={job.user_id for job in jobs})
    failed = {
        item.track.id: item.track
        for job in jobs
        if job.failed > 0
        for item in job.items
        if item.unresolved and item.track is not None and item.track.file_path is None
    }
    broken = [
        track
        for track in failed.values()
        if not _needed_by_others(db, track, job_ids) and _may_delete(db, track, user)
    ]
    _delete_tracks(db, settings, jobs, broken, changes)
    deleted = db.scalars(
        delete(SpotifyImport).where(SpotifyImport.job_id.in_(job_ids)).returning(SpotifyImport.id)
    ).all()
    changes.spotify_imports = bool(deleted)
    for job in jobs:
        db.delete(job)
    db.commit()
    return changes


def archive_done(db: Session, jobs: Iterable[ImportJob], now: datetime) -> int:
    """Archive the jobs that ended and need nothing from the user. Commits."""
    done = [job for job in jobs if not is_active(job) and job.unresolved == 0]
    for job in done:
        job.archived_at = now
    db.commit()
    return len(done)


def _is_settled(db: Session, job: ImportJob, finished_before: datetime) -> bool:
    if job.unresolved == 0:
        return job.finished_at is None or job.finished_at < finished_before
    songs = [
        Song(track.title, track.artist.name, track.duration_s, track.youtube_id)
        for item in job.items
        if item.unresolved and (track := item.track) is not None and track.duration_s is not None
    ]
    if len(songs) < job.unresolved:
        return False
    library = LibrarySongs(db, job.user_id, songs)
    found = [library.find(song) for song in songs]
    return all(track is not None and track.status == "ready" for track in found)


def archive_settled(db: Session, finished_before: datetime, now: datetime) -> set[int]:
    """Archive what ended before `finished_before`, and failed imports whose missing songs came into the
    library from elsewhere. Returns the owners. Commits."""
    statement = select(ImportJob).where(
        ImportJob.archived_at.is_(None), ImportJob.status.in_(("done", "failed"))
    )
    settled = [job for job in db.scalars(statement) if _is_settled(db, job, finished_before)]
    for job in settled:
        job.archived_at = now
    db.commit()
    return {job.user_id for job in settled}
