"""Playlist CRUD, visibility, follow and track-entry endpoints (SPEC §2, appendix B "Playlists")."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, field_validator, model_validator
from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.models import Playlist, PlaylistFollow, User, utcnow
from betterspotify.playlists import (
    PlaylistDetailOut,
    PlaylistOut,
    add_tracks,
    can_add,
    can_reorder,
    get_visible_playlist,
    playlist_detail_out,
    playlist_outs,
    remove_tracks,
    reorder_tracks,
    require_owner,
    touch,
)
from betterspotify.schemas import ApiModel
from betterspotify.security import current_user

router = APIRouter(prefix="/api/playlists", tags=["playlists"])
MAX_ID = 2**63 - 1
Visibility = Literal["private", "shared", "collaborative"]


class PlaylistCreate(BaseModel):
    name: str
    description: str = ""
    visibility: Visibility = "private"

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        stripped = value.strip()
        if not 1 <= len(stripped) <= 100:
            raise ValueError("must be 1-100 characters")
        return stripped

    @field_validator("description")
    @classmethod
    def _validate_description(cls, value: str) -> str:
        if len(value) > 1000:
            raise ValueError("must be at most 1000 characters")
        return value


class PlaylistPatch(BaseModel):
    name: str | None = None
    description: str | None = None
    visibility: Visibility | None = None

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not 1 <= len(stripped) <= 100:
            raise ValueError("must be 1-100 characters")
        return stripped

    @field_validator("description")
    @classmethod
    def _validate_description(cls, value: str | None) -> str | None:
        if value is not None and len(value) > 1000:
            raise ValueError("must be at most 1000 characters")
        return value

    @model_validator(mode="after")
    def _no_nulls(self) -> PlaylistPatch:
        for name in ("name", "description", "visibility"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} must not be null")
        return self


@router.get("", response_model=list[PlaylistOut])
def list_playlists(
    scope: Literal["library", "discover"] = "library",
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> list[PlaylistOut]:
    followed_ids = select(PlaylistFollow.playlist_id).where(PlaylistFollow.user_id == user.id)
    if scope == "discover":
        statement = select(Playlist).where(
            Playlist.owner_id != user.id,
            Playlist.visibility.in_(("shared", "collaborative")),
            ~Playlist.id.in_(followed_ids),
        )
    else:
        statement = select(Playlist).where(or_(Playlist.owner_id == user.id, Playlist.id.in_(followed_ids)))
    statement = statement.order_by(Playlist.updated_at.desc(), Playlist.id.desc())
    playlists = list(db.scalars(statement))
    return playlist_outs(db, playlists, user)


@router.post("", response_model=PlaylistOut, status_code=201)
def create_playlist(
    body: PlaylistCreate,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlaylistOut:
    now = utcnow()
    playlist = Playlist(
        owner_id=user.id,
        name=body.name,
        description=body.description,
        visibility=body.visibility,
        created_at=now,
        updated_at=now,
    )
    db.add(playlist)
    db.commit()
    return playlist_outs(db, [playlist], user)[0]


@router.get("/{playlist_id}", response_model=PlaylistDetailOut)
def get_playlist(
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlaylistDetailOut:
    playlist = get_visible_playlist(db, playlist_id, user)
    return playlist_detail_out(db, playlist, user)


@router.patch("/{playlist_id}", response_model=PlaylistOut)
def update_playlist(
    body: PlaylistPatch,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlaylistOut:
    playlist = get_visible_playlist(db, playlist_id, user)
    require_owner(playlist, user)
    fields = body.model_fields_set
    if "name" in fields and body.name is not None:
        playlist.name = body.name
    if "description" in fields and body.description is not None:
        playlist.description = body.description
    if "visibility" in fields and body.visibility is not None:
        playlist.visibility = body.visibility
        if body.visibility == "private":
            db.execute(delete(PlaylistFollow).where(PlaylistFollow.playlist_id == playlist.id))
    touch(playlist)
    db.commit()
    return playlist_outs(db, [playlist], user)[0]


@router.delete("/{playlist_id}", status_code=204)
def delete_playlist(
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    playlist = get_visible_playlist(db, playlist_id, user)
    require_owner(playlist, user)
    db.delete(playlist)
    db.commit()


class PlaylistAddTracks(BaseModel):
    track_ids: list[int]
    position: int | None = None


class PlaylistTracks(BaseModel):
    track_ids: list[int]


class PlaylistTracksChangeOut(ApiModel):
    added: int
    skipped: int


@router.post("/{playlist_id}/tracks", response_model=PlaylistTracksChangeOut)
def add_playlist_tracks(
    body: PlaylistAddTracks,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlaylistTracksChangeOut:
    playlist = get_visible_playlist(db, playlist_id, user)
    if not can_add(playlist, user):
        raise AppError(403, "forbidden", "You cannot add tracks to this playlist")
    added, skipped = add_tracks(db, playlist, body.track_ids, user, body.position)
    return PlaylistTracksChangeOut(added=added, skipped=skipped)


@router.delete("/{playlist_id}/tracks", status_code=204)
def remove_playlist_tracks(
    body: PlaylistTracks,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    playlist = get_visible_playlist(db, playlist_id, user)
    if playlist.owner_id != user.id and playlist.visibility != "collaborative":
        raise AppError(403, "forbidden", "You cannot remove tracks from this playlist")
    remove_tracks(db, playlist, body.track_ids, user)


@router.patch("/{playlist_id}/tracks/order", status_code=204)
def reorder_playlist_tracks(
    body: PlaylistTracks,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    playlist = get_visible_playlist(db, playlist_id, user)
    if not can_reorder(playlist, user):
        raise AppError(403, "forbidden", "You cannot reorder this playlist")
    reorder_tracks(db, playlist, body.track_ids)


@router.put("/{playlist_id}/follow", status_code=204)
def follow_playlist(
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    playlist = db.get(Playlist, playlist_id)
    if playlist is None:
        raise AppError(404, "playlist_not_found", "Playlist not found")
    if playlist.owner_id == user.id or playlist.visibility not in ("shared", "collaborative"):
        raise AppError(400, "cannot_follow", "This playlist cannot be followed")
    existing = db.get(PlaylistFollow, (user.id, playlist.id))
    if existing is None:
        db.add(PlaylistFollow(user_id=user.id, playlist_id=playlist.id, created_at=utcnow()))
        db.commit()


@router.delete("/{playlist_id}/follow", status_code=204)
def unfollow_playlist(
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    playlist = get_visible_playlist(db, playlist_id, user)
    db.execute(
        delete(PlaylistFollow).where(
            PlaylistFollow.user_id == user.id, PlaylistFollow.playlist_id == playlist.id
        )
    )
    db.commit()
