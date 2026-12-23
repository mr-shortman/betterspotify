"""Album list and detail endpoints."""

from typing import Literal

from fastapi import APIRouter, Depends, Path, Request
from sqlalchemy import func, nulls_last, select
from sqlalchemy.orm import Session, selectinload

from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.events import publish_changed
from betterspotify.models import Album, AlbumFavorite, Artist, Track, User, utcnow
from betterspotify.schemas import AlbumDetailOut, AlbumOut, album_outs, track_outs
from betterspotify.security import current_user
from betterspotify.visibility import in_library

router = APIRouter(prefix="/api/albums", tags=["albums"])

MAX_ID = 2**63 - 1


@router.get("", response_model=list[AlbumOut])
def list_albums(
    sort: Literal["title", "year", "artist"] = "title",
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> list[AlbumOut]:
    counts = (
        select(Track.album_id, func.count(Track.id).label("track_count"))
        .where(Track.album_id.is_not(None), in_library(user.id))
        .group_by(Track.album_id)
        .subquery()
    )
    statement = select(Album).join(counts, Album.id == counts.c.album_id)
    if sort == "year":
        statement = statement.order_by(nulls_last(Album.year.asc()), Album.title.collate("NOCASE"), Album.id)
    elif sort == "artist":
        statement = statement.join(Artist, Album.artist_id == Artist.id).order_by(
            Artist.name.collate("NOCASE"),
            nulls_last(Album.year.asc()),
            Album.title.collate("NOCASE"),
            Album.id,
        )
    else:
        statement = statement.order_by(Album.title.collate("NOCASE"), Album.id)
    albums = list(db.scalars(statement))
    return album_outs(db, albums, user)


@router.get("/{album_id}", response_model=AlbumDetailOut)
def get_album(
    album_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> AlbumDetailOut:
    album = db.get(Album, album_id)
    if album is None:
        raise AppError(404, "album_not_found", "Album not found")
    tracks = list(
        db.scalars(
            select(Track)
            .where(Track.album_id == album.id, in_library(user.id))
            .order_by(nulls_last(Track.track_number.asc()), Track.added_at.asc(), Track.id.asc())
            .options(
                selectinload(Track.artist),
                selectinload(Track.album),
                selectinload(Track.added_by_user),
            )
        )
    )
    if not tracks:
        raise AppError(404, "album_not_found", "Album not found")
    album_out: AlbumOut = album_outs(db, [album], user)[0]
    return AlbumDetailOut(
        **album_out.model_dump(),
        tracks=track_outs(db, tracks, user),
        duration_s=sum(track.duration_s or 0 for track in tracks if track.status == "ready"),
    )


@router.put("/{album_id}/favorite", status_code=204)
def add_favorite(
    request: Request,
    album_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    """Idempotent."""
    seen = select(Track.id).where(Track.album_id == album_id, in_library(user.id))
    if db.scalar(seen.limit(1)) is None:
        raise AppError(404, "album_not_found", "Album not found")
    if db.get(AlbumFavorite, (user.id, album_id)) is None:
        db.add(AlbumFavorite(user_id=user.id, album_id=album_id, created_at=utcnow()))
        db.commit()
        publish_changed(request, "library", user.id)


@router.delete("/{album_id}/favorite", status_code=204)
def remove_favorite(
    request: Request,
    album_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    """Idempotent."""
    favorite = db.get(AlbumFavorite, (user.id, album_id))
    if favorite is not None:
        db.delete(favorite)
        db.commit()
        publish_changed(request, "library", user.id)
