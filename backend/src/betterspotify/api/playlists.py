"""Playlist CRUD, visibility, follow and track-entry endpoints."""

from __future__ import annotations

import shutil
import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Path, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator
from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from betterspotify import paths
from betterspotify.config import Settings
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.events import publish_changed
from betterspotify.media import MediaError, square_jpeg
from betterspotify.models import Playlist, PlaylistFollow, User, utcnow
from betterspotify.playlists import (
    PlaylistDetailOut,
    PlaylistOut,
    add_from_playlists,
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
from betterspotify.security import MAX_LIST_BYTES, LoginFirstRoute, current_user

router = APIRouter(prefix="/api/playlists", tags=["playlists"], route_class=LoginFirstRoute)
MAX_ID = 2**63 - 1
Visibility = Literal["private", "shared", "collaborative"]
PlaylistName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
PlaylistId = Annotated[int, Field(ge=0, le=MAX_ID)]

# 5 MB covers; one byte more means the upload is too large.
MAX_COVER_BYTES = 5 * 1024 * 1024
JPEG_MAGIC = b"\xff\xd8\xff"
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
WEBP_MAGIC = b"RIFF"


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def publish_playlist(request: Request, playlist: Playlist, was_public: bool = False) -> None:
    """Everybody who may see the playlist, or could until now, hears that it changed."""
    public = was_public or playlist.visibility != "private"
    publish_changed(request, "playlists", None if public else playlist.owner_id, playlist_id=playlist.id)


def _is_supported_image(data: bytes) -> bool:
    """Magic bytes only; the declared content type and file name are never trusted."""
    if data.startswith(JPEG_MAGIC) or data.startswith(PNG_MAGIC):
        return True
    return len(data) >= 12 and data.startswith(WEBP_MAGIC) and data[8:12] == b"WEBP"


async def _read_cover(file: UploadFile) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while chunk := await file.read(64 * 1024):
        chunks.append(chunk)
        total += len(chunk)
        if total > MAX_COVER_BYTES:
            raise AppError(413, "too_large", "Cover image must be at most 5 MB")
    return b"".join(chunks)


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
    request: Request,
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
    publish_playlist(request, playlist)
    return playlist_outs(db, [playlist], user)[0]


class PlaylistMerge(BaseModel):
    """Merges into the playlist `target_id`, or into a new one called `name`. The sources stay as they are."""

    source_ids: list[PlaylistId] = Field(min_length=1, max_length=500)
    target_id: PlaylistId | None = None
    name: PlaylistName | None = None

    @model_validator(mode="after")
    def _one_target(self) -> PlaylistMerge:
        if (self.target_id is None) == (self.name is None):
            raise ValueError("exactly one of target_id and name is needed")
        return self


class PlaylistMergeOut(ApiModel):
    playlist: PlaylistOut
    added: int
    skipped: int


def _new_private_playlist(db: Session, user: User, name: str, description: str = "") -> Playlist:
    now = utcnow()
    playlist = Playlist(
        owner_id=user.id,
        name=name,
        description=description,
        visibility="private",
        created_at=now,
        updated_at=now,
    )
    db.add(playlist)
    db.flush()
    return playlist


@router.post("/merge", response_model=PlaylistMergeOut)
def merge_playlists(
    body: PlaylistMerge,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlaylistMergeOut:
    source_ids = [source_id for source_id in dict.fromkeys(body.source_ids) if source_id != body.target_id]
    sources = [get_visible_playlist(db, source_id, user) for source_id in source_ids]
    if body.target_id is not None:
        target = get_visible_playlist(db, body.target_id, user)
        if not can_add(target, user):
            raise AppError(403, "forbidden", "You cannot add tracks to this playlist")
    else:
        target = _new_private_playlist(db, user, body.name or "")
    added, skipped = add_from_playlists(db, target, sources, user)
    publish_playlist(request, target)
    return PlaylistMergeOut(playlist=playlist_outs(db, [target], user)[0], added=added, skipped=skipped)


class PlaylistFork(BaseModel):
    name: PlaylistName


@router.post("/{playlist_id}/fork", response_model=PlaylistOut, status_code=201)
def fork_playlist(
    body: PlaylistFork,
    request: Request,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlaylistOut:
    """An own, private copy with description, cover and tracks that no longer follows the original."""
    source = get_visible_playlist(db, playlist_id, user)
    fork = _new_private_playlist(db, user, body.name, source.description)
    if source.cover_path is not None:
        settings = _settings(request)
        cover = paths.absolute(settings, source.cover_path)
        if cover.is_file():
            fork.cover_path = paths.playlist_cover_rel_path(fork.id)
            shutil.copyfile(cover, paths.absolute(settings, fork.cover_path))
    add_from_playlists(db, fork, [source], user)
    publish_playlist(request, fork)
    return playlist_outs(db, [fork], user)[0]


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
    request: Request,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlaylistOut:
    playlist = get_visible_playlist(db, playlist_id, user)
    require_owner(playlist, user)
    was_public = playlist.visibility != "private"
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
    publish_playlist(request, playlist, was_public)
    return playlist_outs(db, [playlist], user)[0]


@router.delete("/{playlist_id}", status_code=204)
def delete_playlist(
    request: Request,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    playlist = get_visible_playlist(db, playlist_id, user)
    require_owner(playlist, user)
    if playlist.cover_path:
        paths.absolute(_settings(request), playlist.cover_path).unlink(missing_ok=True)
    db.delete(playlist)
    db.commit()
    publish_playlist(request, playlist)


@router.get("/{playlist_id}/cover")
def get_playlist_cover(
    request: Request,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FileResponse:
    playlist = get_visible_playlist(db, playlist_id, user)
    if playlist.cover_path is None:
        raise AppError(404, "cover_not_found", "Playlist has no custom cover")
    file_path = paths.absolute(_settings(request), playlist.cover_path)
    if not file_path.is_file():
        raise AppError(404, "cover_not_found", "Playlist has no custom cover")
    cache = "private, no-store" if playlist.visibility == "private" else "private, no-cache"
    return FileResponse(file_path, media_type="image/jpeg", headers={"Cache-Control": cache})


@router.put("/{playlist_id}/cover", response_model=PlaylistOut, max_body_size=2 * MAX_COVER_BYTES)
async def upload_playlist_cover(
    request: Request,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlaylistOut:
    playlist = get_visible_playlist(db, playlist_id, user)
    require_owner(playlist, user)
    data = await _read_cover(file)
    if not _is_supported_image(data):
        raise AppError(400, "invalid_image", "Cover must be a JPEG, PNG or WebP image")
    settings = _settings(request)
    tmp_dir = paths.tmp_dir(settings)
    tmp_dir.mkdir(parents=True, exist_ok=True)
    tmp_path = tmp_dir / f"upload_{uuid.uuid4().hex}"
    tmp_path.write_bytes(data)
    dest = paths.absolute(settings, paths.playlist_cover_rel_path(playlist.id))
    try:
        square_jpeg(tmp_path, dest, 600)
    except MediaError as exc:
        raise AppError(400, "invalid_image", "Cover image could not be processed") from exc
    finally:
        tmp_path.unlink(missing_ok=True)
    playlist.cover_path = paths.playlist_cover_rel_path(playlist.id)
    touch(playlist)
    db.commit()
    publish_playlist(request, playlist)
    return playlist_outs(db, [playlist], user)[0]


@router.delete("/{playlist_id}/cover", status_code=204)
def delete_playlist_cover(
    request: Request,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    playlist = get_visible_playlist(db, playlist_id, user)
    require_owner(playlist, user)
    if playlist.cover_path:
        paths.absolute(_settings(request), playlist.cover_path).unlink(missing_ok=True)
    playlist.cover_path = None
    touch(playlist)
    db.commit()
    publish_playlist(request, playlist)


class PlaylistAddTracks(BaseModel):
    track_ids: list[int]
    position: int | None = None


class PlaylistTracks(BaseModel):
    track_ids: list[int]


class PlaylistTracksChangeOut(ApiModel):
    added: int
    skipped: int


@router.post("/{playlist_id}/tracks", response_model=PlaylistTracksChangeOut, max_body_size=MAX_LIST_BYTES)
def add_playlist_tracks(
    body: PlaylistAddTracks,
    request: Request,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlaylistTracksChangeOut:
    playlist = get_visible_playlist(db, playlist_id, user)
    if not can_add(playlist, user):
        raise AppError(403, "forbidden", "You cannot add tracks to this playlist")
    added, skipped = add_tracks(db, playlist, body.track_ids, user, body.position)
    publish_playlist(request, playlist)
    return PlaylistTracksChangeOut(added=added, skipped=skipped)


@router.delete("/{playlist_id}/tracks", status_code=204, max_body_size=MAX_LIST_BYTES)
def remove_playlist_tracks(
    body: PlaylistTracks,
    request: Request,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    playlist = get_visible_playlist(db, playlist_id, user)
    if playlist.owner_id != user.id and playlist.visibility != "collaborative":
        raise AppError(403, "forbidden", "You cannot remove tracks from this playlist")
    remove_tracks(db, playlist, body.track_ids, user)
    publish_playlist(request, playlist)


@router.patch("/{playlist_id}/tracks/order", status_code=204, max_body_size=MAX_LIST_BYTES)
def reorder_playlist_tracks(
    body: PlaylistTracks,
    request: Request,
    playlist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    playlist = get_visible_playlist(db, playlist_id, user)
    if not can_reorder(playlist, user):
        raise AppError(403, "forbidden", "You cannot reorder this playlist")
    reorder_tracks(db, playlist, body.track_ids, user)
    publish_playlist(request, playlist)


@router.put("/{playlist_id}/follow", status_code=204)
def follow_playlist(
    request: Request,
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
        publish_changed(request, "playlists", user.id, playlist_id=playlist.id)


@router.delete("/{playlist_id}/follow", status_code=204)
def unfollow_playlist(
    request: Request,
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
    publish_changed(request, "playlists", user.id, playlist_id=playlist.id)
