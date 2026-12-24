"""Original source measurements, recording identification and review of individual replacements."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query, Request
from pydantic import BaseModel
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from homejam.api.imports import publish_import
from homejam.api.tracks import MAX_ID, _track_options
from homejam.db import begin_write, get_db
from homejam.errors import AppError
from homejam.events import publish_changed, track_event
from homejam.models import PlayHistory, Track, Upload, User
from homejam.musicbrainz import MusicBrainz, Recording
from homejam.scanner import Scanner, ScanStatus
from homejam.schemas import TrackOut, track_out, track_outs
from homejam.security import current_user
from homejam.uploads import LibrarySongs, import_uploads
from homejam.visibility import get_visible_track, in_library

router = APIRouter(prefix="/api/quality", tags=["quality"])
Group = Literal["all", "lossless", "lossy", "unknown"]


class QualityPage(BaseModel):
    counts: dict[str, int]
    tracks: list[TrackOut]
    scanner: ScanStatus | None


@router.get("")
def quality(
    request: Request,
    group: Group = "all",
    offset: int = Query(0, ge=0, le=MAX_ID),
    limit: int = Query(50, ge=1, le=100),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> QualityPage:
    visible = in_library(user.id) & (Track.status == "ready")
    kind = case(
        (Track.source_audio.is_(None), "unknown"),
        (Track.source_audio["lossless"].as_boolean(), "lossless"),
        else_="lossy",
    )
    counts: dict[str, int] = {
        group_name: total
        for group_name, total in db.execute(select(kind, func.count()).where(visible).group_by(kind))
    }
    counts["all"] = sum(counts.values())
    plays = (
        select(PlayHistory.track_id, func.sum(PlayHistory.played_ms).label("time"))
        .where(PlayHistory.user_id == user.id)
        .group_by(PlayHistory.track_id)
        .subquery()
    )
    query = select(Track).outerjoin(plays, plays.c.track_id == Track.id).where(visible)
    if group != "all":
        query = query.where(kind == group)
    tracks = db.scalars(
        query.options(*_track_options())
        .order_by(plays.c.time.desc(), Track.id.desc())
        .offset(offset)
        .limit(limit)
    ).all()
    scanner: Scanner = request.app.state.scanner
    return QualityPage(
        counts=counts,
        tracks=track_outs(db, tracks, user),
        scanner=scanner.status if scanner.enabled and user.id == scanner.settings.import_user_id else None,
    )


@router.get("/pending")
def pending(db: Session = Depends(get_db), user: User = Depends(current_user)) -> int:
    """The Downloads indicator needs only a count, even for an entire folder of proposed upgrades."""
    return (
        db.scalar(
            select(func.count(Upload.id)).where(Upload.user_id == user.id, Upload.auto_private.is_not(None))
        )
        or 0
    )


@router.post("/{track_id}/identify")
def identify(
    request: Request,
    track_id: int = Path(ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> list[Recording]:
    """Only on the user's explicit request. Release the database connection before network I/O."""
    track = get_visible_track(db, track_id, user.id)
    title, artist, duration, isrc = track.title, track.artist.name, track.duration_s, track.isrc
    db.close()
    music: MusicBrainz = request.app.state.musicbrainz
    return music.search(title, artist, duration, isrc)


class RecordingChoice(BaseModel):
    version: str
    recording_id: UUID | None


@router.post("/{track_id}/recording")
def choose_recording(
    request: Request,
    body: RecordingChoice,
    track_id: int = Path(ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> TrackOut:
    begin_write(db)
    track = get_visible_track(db, track_id, user.id)
    if track.youtube_id != body.version or track.status != "ready":
        raise AppError(409, "source_changed", "Source changed while identifying the recording")
    track.recording_id = str(body.recording_id) if body.recording_id else None
    db.commit()
    request.app.state.events.publish(track_event(track))
    return track_out(db, track, user)


class Upgrade(BaseModel):
    source_id: str
    track_id: int | None
    version: str | None
    private: bool


@router.post("/uploads/{upload_id}", status_code=204)
def accept(
    request: Request,
    body: Upgrade,
    upload_id: int = Path(ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    """The decision covers exactly the two files compared. Recheck both under the write lock."""
    begin_write(db)
    upload = db.get(Upload, upload_id)
    if not upload or upload.user_id != user.id:
        raise AppError(404, "upload_not_found", "Upload not found")
    match = LibrarySongs(db, user.id, [upload]).find(upload)
    if match is not None and match.status == "failed":
        match = None
    if (
        upload.source_id != body.source_id
        or (match.id if match else None) != body.track_id
        or (match.youtube_id if match else None) != body.version
    ):
        raise AppError(409, "source_changed", "Recording or matching file has changed")
    result = import_uploads(
        db,
        request.app.state.settings,
        user,
        only=[upload],
        private=body.private,
        replace={upload_id},
        keep={upload_id},
    )
    if result.job is None:
        raise AppError(409, "track_busy", "Track is being downloaded")
    publish_import(request, result.job, result.tracks)
    publish_changed(request, "uploads", user.id)
