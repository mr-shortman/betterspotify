"""Play history endpoints."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session, selectinload

from homejam.db import get_db
from homejam.errors import AppError
from homejam.events import publish_changed
from homejam.models import PlayHistory, Track, User, utcnow
from homejam.player import PlayerHub
from homejam.schemas import TrackOut, UtcDateTime, track_out
from homejam.security import current_user
from homejam.visibility import get_visible_track, visible_to

router = APIRouter(prefix="/api/history", tags=["history"])
MAX_ID = 2**63 - 1
# A play counts when at least 30 s or 50 % of the track were heard, whichever comes first.
MIN_PLAY_MS = 30000
# As in `player/playOutbox.ts`, `PlayOutbox.kt` and `PlayOutbox.swift`.
MAX_BATCH = 500


class PlaySourceIn(BaseModel):
    """The context of the player. A type the server does not know is no reason to lose the play."""

    type: str | None = Field(default=None, max_length=20)
    id: int | None = Field(default=None, ge=0, le=MAX_ID)


class HistoryIn(BaseModel):
    track_id: int = Field(ge=0, le=MAX_ID)
    # Negative values stay valid here so they reach the 400 `play_too_short` check.
    played_ms: int = Field(le=MAX_ID)
    # When the client counted it. The same play sent twice, because the answer got lost, counts once.
    played_at: datetime | None = None
    # Null for what the user queued. Apps from before 2026-12-25 do not send it.
    context: PlaySourceIn | None = None


class HistoryBatchIn(BaseModel):
    plays: list[HistoryIn] = Field(max_length=MAX_BATCH)


class HistoryEntryOut(BaseModel):
    track: TrackOut
    played_at: UtcDateTime


def _play_threshold(track: Track) -> int:
    """`min(30000, duration_s * 500)`; a track without a known duration needs the full 30 s."""
    if track.duration_s is None:
        return MIN_PLAY_MS
    return min(MIN_PLAY_MS, track.duration_s * 500)


def _played_at(value: datetime | None, now: datetime) -> datetime:
    """Naive UTC like everything in the database; the clock of a device may be ahead."""
    if value is None:
        return now
    if value.tzinfo is not None:
        try:
            value = value.astimezone(UTC).replace(tzinfo=None)
        except OverflowError:
            return now
    return min(value, now)


def _add_play(
    db: Session,
    user: User,
    play: HistoryIn,
    now: datetime,
    source: tuple[str | None, int | None] = (None, None),
) -> bool:
    """False when the play is known already. `source` counts when the app does not say where it came from."""
    played_at = _played_at(play.played_at, now)
    if play.played_at is not None:
        known = select(PlayHistory.id).where(
            PlayHistory.user_id == user.id,
            PlayHistory.played_at == played_at,
            PlayHistory.track_id == play.track_id,
        )
        if db.scalar(known.limit(1)) is not None:
            return False
    if "context" in play.model_fields_set:
        source = (play.context.type, play.context.id) if play.context is not None else (None, None)
    context_type, context_id = source
    db.add(
        PlayHistory(
            user_id=user.id,
            track_id=play.track_id,
            played_at=played_at,
            played_ms=play.played_ms,
            context_type=context_type,
            context_id=context_id,
        )
    )
    db.flush()
    return True


def _player(request: Request) -> PlayerHub:
    player: PlayerHub = request.app.state.player
    return player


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
        for track in db.scalars(
            select(Track).where(Track.id.in_(track_ids), visible_to(user.id)).options(*_track_options())
        )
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
    """Record a play; the threshold is checked again on the server."""
    track = get_visible_track(db, body.track_id, user.id)
    if body.played_ms < _play_threshold(track):
        raise AppError(400, "play_too_short", "Played time is below the counting threshold")
    source = _player(request).source_of(user.id, body.track_id)
    if _add_play(db, user, body, utcnow(), source):
        db.commit()
        _player(request).plays_counted(user.id, [(body.track_id, body.played_ms)])
        publish_changed(request, "history", user.id)


@router.post("/batch", status_code=204)
def create_history_batch(
    body: HistoryBatchIn,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    """Plays of a device that had no connection. What does not count (any more) is left out without an error,
    because the device could not do anything about it."""
    track_ids = {play.track_id for play in body.plays}
    tracks = {
        track.id: track
        for track in db.scalars(select(Track).where(Track.id.in_(track_ids), visible_to(user.id)))
    }
    now = utcnow()
    added: list[tuple[int, int]] = []
    for play in body.plays:
        track = tracks.get(play.track_id)
        counts = track is not None and play.played_ms >= _play_threshold(track)
        if counts and _add_play(db, user, play, now):
            added.append((play.track_id, play.played_ms))
    if added:
        db.commit()
        _player(request).plays_counted(user.id, added)
        publish_changed(request, "history", user.id)
