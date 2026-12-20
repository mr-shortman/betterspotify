"""Shared Pydantic output models (SPEC appendix B)."""

from collections.abc import Sequence
from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, PlainSerializer
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.models import Like, Track, User


def _utc_zulu(value: datetime) -> str:
    return value.replace(microsecond=0).isoformat() + "Z"


UtcDateTime = Annotated[datetime, PlainSerializer(_utc_zulu, when_used="json")]


class ApiModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class UserRefOut(ApiModel):
    id: int
    username: str


class UserOut(UserRefOut):
    role: str
    created_at: UtcDateTime


class MeOut(UserOut):
    locale: str | None
    theme: str
    normalize_volume: bool


class ArtistRefOut(ApiModel):
    id: int
    name: str


class AlbumRefOut(ApiModel):
    id: int
    title: str


class TrackOut(ApiModel):
    id: int
    youtube_id: str
    title: str
    artist: ArtistRefOut
    album: AlbumRefOut | None
    year: int | None
    duration_s: int | None
    status: str
    error_code: str | None
    error: str | None
    has_cover: bool
    gain_db: float | None
    added_by: UserRefOut | None
    added_at: UtcDateTime
    liked: bool
    can_delete: bool


def track_outs(db: Session, tracks: Sequence[Track], user: User) -> list[TrackOut]:
    """Track outputs with `user`'s like flags; every like is loaded with one query (no N+1 in lists)."""
    track_ids = [track.id for track in tracks]
    liked_ids: set[int] = set()
    if track_ids:
        liked_ids = set(
            db.scalars(select(Like.track_id).where(Like.user_id == user.id, Like.track_id.in_(track_ids)))
        )
    return [_track_out(track, user, liked_ids) for track in tracks]


def track_out(db: Session, track: Track, user: User) -> TrackOut:
    liked_ids = {
        track_id
        for track_id in db.scalars(
            select(Like.track_id).where(Like.user_id == user.id, Like.track_id == track.id)
        )
    }
    return _track_out(track, user, liked_ids)


def _track_out(track: Track, user: User, liked_ids: set[int]) -> TrackOut:
    added_by = track.added_by_user
    album = track.album
    return TrackOut(
        id=track.id,
        youtube_id=track.youtube_id,
        title=track.title,
        artist=ArtistRefOut.model_validate(track.artist),
        album=AlbumRefOut.model_validate(album) if album is not None else None,
        year=track.year,
        duration_s=track.duration_s,
        status=track.status,
        error_code=track.error_code,
        error=track.error,
        has_cover=track.has_cover,
        gain_db=track.gain_db,
        added_by=UserRefOut.model_validate(added_by) if added_by is not None else None,
        added_at=track.added_at,
        liked=track.id in liked_ids,
        can_delete=user.role == "admin" or track.added_by == user.id,
    )
