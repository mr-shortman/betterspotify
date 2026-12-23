"""Artist list, detail, rename and merge endpoints."""

from typing import Literal

from fastapi import APIRouter, Depends, Path, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import Subquery, desc, func, nulls_last, select
from sqlalchemy.orm import Session, selectinload

from betterspotify import catalog
from betterspotify.artist_duplicates import find_duplicates, mark_distinct
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.events import EventBus, publish_changed, track_event
from betterspotify.models import Album, Artist, Track, User
from betterspotify.schemas import (
    AlbumOut,
    ApiModel,
    ArtistDetailOut,
    ArtistOut,
    album_outs,
    artist_outs,
    track_outs,
)
from betterspotify.security import current_user
from betterspotify.visibility import is_artist_visible, visible_to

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


class DistinctRequest(BaseModel):
    other_id: int = Field(ge=0, le=MAX_ID)


class ArtistPairOut(ApiModel):
    artists: list[ArtistOut]


def _visible_artist(db: Session, artist_id: int, user: User) -> Artist:
    artist = db.get(Artist, artist_id)
    if artist is None or not is_artist_visible(db, artist_id, user.id):
        raise AppError(404, "artist_not_found", "Artist not found")
    return artist


def _track_counts(user: User) -> Subquery:
    return (
        select(Track.artist_id, func.count(Track.id).label("track_count"))
        .where(visible_to(user.id))
        .group_by(Track.artist_id)
        .subquery()
    )


@router.get("", response_model=list[ArtistOut])
def list_artists(
    sort: Literal["name", "track_count"] = "name",
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> list[ArtistOut]:
    counts = _track_counts(user)
    statement = select(Artist).join(counts, Artist.id == counts.c.artist_id)
    if sort == "track_count":
        statement = statement.order_by(desc(counts.c.track_count), Artist.name.collate("NOCASE"), Artist.id)
    else:
        statement = statement.order_by(Artist.name.collate("NOCASE"), Artist.id)
    artists = list(db.scalars(statement))
    return artist_outs(db, artists, user)


@router.get("/duplicates", response_model=list[ArtistPairOut])
def list_duplicates(db: Session = Depends(get_db), user: User = Depends(current_user)) -> list[ArtistPairOut]:
    """Pairs of the artist list that are probably the same; the one with more tracks comes first."""
    counts = _track_counts(user)
    artists = list(db.scalars(select(Artist).join(counts, Artist.id == counts.c.artist_id)))
    pairs = find_duplicates(db, artists)
    outs = {out.id: out for out in artist_outs(db, [artist for pair in pairs for artist in pair], user)}
    return [
        ArtistPairOut(artists=sorted((outs[a.id], outs[b.id]), key=lambda out: (-out.track_count, out.id)))
        for a, b in pairs
    ]


@router.get("/{artist_id}", response_model=ArtistDetailOut)
def get_artist(
    artist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> ArtistDetailOut:
    artist = _visible_artist(db, artist_id, user)
    tracks = list(
        db.scalars(
            select(Track)
            .where(Track.artist_id == artist.id, visible_to(user.id))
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
            .where(
                Album.artist_id == artist.id, Album.id.in_(select(Track.album_id).where(visible_to(user.id)))
            )
            .order_by(nulls_last(Album.year.asc()), Album.title.collate("NOCASE"), Album.id)
        )
    )
    appears_on = list(
        db.scalars(
            select(Album)
            .where(
                Album.artist_id != artist.id,
                Album.id.in_(select(Track.album_id).where(Track.artist_id == artist.id, visible_to(user.id))),
            )
            .order_by(nulls_last(Album.year.asc()), Album.title.collate("NOCASE"), Album.id)
        )
    )
    artist_out: ArtistOut = artist_outs(db, [artist], user)[0]
    album_outs_list: list[AlbumOut] = album_outs(db, albums, user)
    return ArtistDetailOut(
        **artist_out.model_dump(),
        albums=album_outs_list,
        appears_on=album_outs(db, appears_on, user),
        tracks=track_outs(db, tracks, user),
        duration_s=sum(track.duration_s or 0 for track in tracks if track.status == "ready"),
    )


@router.patch("/{artist_id}", response_model=ArtistOut)
def rename_artist(
    body: ArtistPatch,
    request: Request,
    artist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> ArtistOut:
    artist = _visible_artist(db, artist_id, user)
    normalized = catalog.normalize_name(body.name)
    other = db.scalar(select(Artist).where(Artist.name_normalized == normalized, Artist.id != artist.id))
    if other is not None and not is_artist_visible(db, other.id, user.id):
        # Only private tracks of others have an artist with this name. Its existence stays a secret:
        # both become one.
        catalog.merge_artists(db, other, artist)
    elif other is not None:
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
    return artist_outs(db, [artist], user)[0]


@router.post("/{artist_id}/merge", response_model=ArtistOut)
def merge_artist(
    body: MergeRequest,
    request: Request,
    artist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> ArtistOut:
    source = _visible_artist(db, artist_id, user)
    if body.into_id == artist_id:
        raise AppError(400, "merge_into_self", "An artist cannot be merged into itself")
    target = _visible_artist(db, body.into_id, user)
    moved_ids = catalog.merge_artists(db, source, target)
    db.commit()
    if not moved_ids:
        publish_changed(request, "library")
    else:
        tracks = list(db.scalars(select(Track).where(Track.id.in_(moved_ids))))
        bus: EventBus = request.app.state.events
        for track in tracks:
            bus.publish(track_event(track))
    return artist_outs(db, [target], user)[0]


@router.post("/{artist_id}/distinct", status_code=204)
def mark_artists_distinct(
    body: DistinctRequest,
    request: Request,
    artist_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    """The two are not the same: the pair is no longer suggested to anybody."""
    artist = _visible_artist(db, artist_id, user)
    other = _visible_artist(db, body.other_id, user)
    if artist.id == other.id:
        raise AppError(400, "merge_into_self", "Two different artists are needed")
    mark_distinct(db, artist.id, other.id)
    db.commit()
    publish_changed(request, "library")
