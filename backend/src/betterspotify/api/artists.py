"""Artist list, detail, rename and merge endpoints (SPEC §4, appendix B "Artists, albums, search")."""

from typing import Literal

from fastapi import APIRouter, Depends, Path, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import desc, func, nulls_last, select
from sqlalchemy.orm import Session, selectinload

from betterspotify import catalog
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.events import Event, EventBus, publish_changed
from betterspotify.models import Album, Artist, Track, User
from betterspotify.schemas import (
    AlbumOut,
    ArtistDetailOut,
    ArtistOut,
    album_outs,
    artist_outs,
    track_outs,
)
from betterspotify.security import current_user

router = APIRouter(prefix="/api/artists", tags=["artists"])

MAX_ID = 2**63 - 1


class ArtistPatch(BaseModel):
    name: str

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        stripped = value.strip()
        if not 1 <= len(stripped) <= 200:
            raise ValueError("must be 1-200 characters")
        if not catalog.normalize_name(stripped):
            raise ValueError("name has no searchable characters")
        return stripped


class MergeRequest(BaseModel):
    into_id: int = Field(ge=0, le=MAX_ID)


@router.get("", response_model=list[ArtistOut])
def list_artists(
    sort: Literal["name", "track_count"] = "name",
    db: Session = Depends(get_db),
    _user: User = Depends(current_user),
) -> list[ArtistOut]:
    counts = (
        select(Track.artist_id, func.count(Track.id).label("track_count"))
        .group_by(Track.artist_id)
        .subquery()
    )
    statement = select(Artist).join(counts, Artist.id == counts.c.artist_id)
    if sort == "track_count":
        statement = statement.order_by(desc(counts.c.track_count), Artist.name.collate("NOCASE"), Artist.id)
    else:
        statement = statement.order_by(Artist.name.collate("NOCASE"), Artist.id)
    artists = list(db.scalars(statement))
    return artist_outs(db, artists)


@router.get("/{artist_id}", response_model=ArtistDetailOut)
def get_artist(
    artist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> ArtistDetailOut:
    artist = db.get(Artist, artist_id)
    if artist is None:
        raise AppError(404, "artist_not_found", "Artist not found")
    tracks = list(
        db.scalars(
            select(Track)
            .where(Track.artist_id == artist.id)
            .order_by(Track.added_at.asc(), Track.id.asc())
            .options(
                selectinload(Track.artist),
                selectinload(Track.album),
                selectinload(Track.added_by_user),
            )
        )
    )
    albums = list(
        db.scalars(
            select(Album)
            .where(Album.artist_id == artist.id)
            .order_by(nulls_last(Album.year.asc()), Album.title.collate("NOCASE"), Album.id)
        )
    )
    appears_on = list(
        db.scalars(
            select(Album)
            .where(
                Album.artist_id != artist.id,
                Album.id.in_(select(Track.album_id).where(Track.artist_id == artist.id)),
            )
            .order_by(nulls_last(Album.year.asc()), Album.title.collate("NOCASE"), Album.id)
        )
    )
    duration = db.scalar(
        select(func.coalesce(func.sum(Track.duration_s), 0)).where(
            Track.artist_id == artist.id, Track.status == "ready"
        )
    )
    artist_out: ArtistOut = artist_outs(db, [artist])[0]
    album_outs_list: list[AlbumOut] = album_outs(db, albums)
    return ArtistDetailOut(
        **artist_out.model_dump(),
        albums=album_outs_list,
        appears_on=album_outs(db, appears_on),
        tracks=track_outs(db, tracks, user),
        duration_s=int(duration or 0),
    )


@router.patch("/{artist_id}", response_model=ArtistOut)
def rename_artist(
    body: ArtistPatch,
    request: Request,
    artist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    _user: User = Depends(current_user),
) -> ArtistOut:
    artist = db.get(Artist, artist_id)
    if artist is None:
        raise AppError(404, "artist_not_found", "Artist not found")
    normalized = catalog.normalize_name(body.name)
    other = db.scalar(select(Artist).where(Artist.name_normalized == normalized, Artist.id != artist.id))
    if other is not None:
        raise AppError(
            409,
            "artist_exists",
            "An artist with this name already exists",
            extra={"other_id": other.id},
        )
    artist.name = body.name
    artist.name_normalized = normalized
    track_ids = list(db.scalars(select(Track.id).where(Track.artist_id == artist.id)))
    catalog.reindex_tracks(db, track_ids)
    db.commit()
    publish_changed(request, "library")
    return artist_outs(db, [artist])[0]


@router.post("/{artist_id}/merge", response_model=ArtistOut)
def merge_artist(
    body: MergeRequest,
    request: Request,
    artist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    _user: User = Depends(current_user),
) -> ArtistOut:
    source = db.get(Artist, artist_id)
    if source is None:
        raise AppError(404, "artist_not_found", "Artist not found")
    if body.into_id == artist_id:
        raise AppError(400, "merge_into_self", "An artist cannot be merged into itself")
    target = db.get(Artist, body.into_id)
    if target is None:
        raise AppError(404, "artist_not_found", "Artist not found")
    moved_ids = catalog.merge_artists(db, source, target)
    db.commit()
    if not moved_ids:
        publish_changed(request, "library")
    else:
        tracks = list(db.scalars(select(Track).where(Track.id.in_(moved_ids))))
        bus: EventBus = request.app.state.events
        for track in tracks:
            bus.publish(
                Event(
                    type="track",
                    data={
                        "id": track.id,
                        "youtube_id": track.youtube_id,
                        "status": track.status,
                    },
                )
            )
    return artist_outs(db, [target])[0]
