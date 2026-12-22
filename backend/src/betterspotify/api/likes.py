"""Like endpoints (SPEC appendix B "Likes, history, player state")."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Path, Request
from sqlalchemy import desc, select
from sqlalchemy.orm import Session, selectinload

from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.events import publish_changed
from betterspotify.models import Like, Track, User, utcnow
from betterspotify.schemas import TrackOut, track_outs
from betterspotify.security import current_user

router = APIRouter(prefix="/api/likes", tags=["likes"])
MAX_ID = 2**63 - 1


def _track_options() -> tuple[Any, ...]:
    return (
        selectinload(Track.artist),
        selectinload(Track.album),
        selectinload(Track.added_by_user),
    )


@router.get("", response_model=list[TrackOut])
def list_likes(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> list[TrackOut]:
    """Liked tracks, newest like first (appendix B)."""
    statement = (
        select(Track)
        .join(Like, Like.track_id == Track.id)
        .where(Like.user_id == user.id)
        .options(*_track_options())
        .order_by(desc(Like.created_at), desc(Track.id))
    )
    tracks = list(db.scalars(statement).all())
    return track_outs(db, tracks, user)


@router.put("/{track_id}", status_code=204)
def put_like(
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    """Like a track; idempotent, the first like time is kept."""
    track = db.get(Track, track_id)
    if track is None:
        raise AppError(404, "track_not_found", "Track not found")
    like = db.get(Like, (user.id, track.id))
    if like is None:
        db.add(Like(user_id=user.id, track_id=track.id, created_at=utcnow()))
        db.commit()
        publish_changed(request, "likes", user.id, track_id=track_id, liked=True)


@router.delete("/{track_id}", status_code=204)
def delete_like(
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    """Remove a like; idempotent."""
    track = db.get(Track, track_id)
    if track is None:
        raise AppError(404, "track_not_found", "Track not found")
    like = db.get(Like, (user.id, track.id))
    if like is not None:
        db.delete(like)
        db.commit()
        publish_changed(request, "likes", user.id, track_id=track_id, liked=False)
