"""Play history endpoints (SPEC §4, appendix B "Likes, history, player state")."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session, selectinload

from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.events import publish_changed
from betterspotify.models import PlayHistory, Track, User, utcnow
from betterspotify.schemas import TrackOut, UtcDateTime, track_out
from betterspotify.security import current_user

router = APIRouter(prefix="/api/history", tags=["history"])
MAX_ID = 2**63 - 1
# A play counts when at least 30 s or 50 % of the track were heard, whichever comes first (SPEC §4).
MIN_PLAY_MS = 30000


class HistoryIn(BaseModel):
    track_id: int = Field(ge=0, le=MAX_ID)
    # Negative values stay valid here so they reach the 400 `play_too_short` check.
    played_ms: int = Field(le=MAX_ID)


class HistoryEntryOut(BaseModel):
    track: TrackOut
    played_at: UtcDateTime


def _play_threshold(track: Track) -> int:
    """`min(30000, duration_s * 500)`; a track without a known duration needs the full 30 s."""
    if track.duration_s is None:
        return MIN_PLAY_MS
    return min(MIN_PLAY_MS, track.duration_s * 500)


def _track_options() -> tuple[Any, ...]:
    return (
        selectinload(Track.artist),
        selectinload(Track.album),
        selectinload(Track.added_by_user),
    )


@router.get("", response_model=list[HistoryEntryOut])
def list_history(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    limit: int = Query(default=50, ge=1, le=200),
) -> list[HistoryEntryOut]:
    """The user's plays, newest first."""
    plays = db.scalars(
        select(PlayHistory)
        .where(PlayHistory.user_id == user.id)
        .order_by(desc(PlayHistory.played_at), desc(PlayHistory.id))
        .limit(limit)
    ).all()
    track_ids = [play.track_id for play in plays]
    tracks = {
        track.id: track
        for track in db.scalars(select(Track).where(Track.id.in_(track_ids)).options(*_track_options())).all()
    }
    return [
        HistoryEntryOut(track=track_out(db, tracks[play.track_id], user), played_at=play.played_at)
        for play in plays
        if play.track_id in tracks
    ]


@router.post("", status_code=204)
def create_history(
    body: HistoryIn,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    """Record a play; the threshold is checked again on the server (SPEC §4)."""
    track = db.get(Track, body.track_id)
    if track is None:
        raise AppError(404, "track_not_found", "Track not found")
    if body.played_ms < _play_threshold(track):
        raise AppError(400, "play_too_short", "Played time is below the counting threshold")
    db.add(PlayHistory(user_id=user.id, track_id=track.id, played_at=utcnow(), played_ms=body.played_ms))
    db.commit()
    publish_changed(request, "history", user.id)
