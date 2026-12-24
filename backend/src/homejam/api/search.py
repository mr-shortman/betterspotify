"""Search over tracks, artists, albums and playlists; YouTube link detection first."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Query, Request
from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session, selectinload

from homejam import catalog
from homejam.config import Settings
from homejam.db import get_db
from homejam.descriptions import encode_descriptions, model_to_encode
from homejam.fuzzy import FuzzyQuery, closest
from homejam.models import Album, Artist, Playlist, Track, User
from homejam.playlists import PlaylistOut, playlist_outs
from homejam.schemas import (
    AlbumOut,
    ApiModel,
    ArtistOut,
    TrackOut,
    album_outs,
    artist_outs,
    track_outs,
)
from homejam.security import current_user
from homejam.sound import SoundHub, has_text_half
from homejam.text_encoder import TextEncoder
from homejam.visibility import in_library
from homejam.youtube_url import UrlError, parse_youtube_url

router = APIRouter(prefix="/api/search", tags=["search"])

DEFAULT_LIMIT = 20
MAX_LIMIT = 50


class YoutubeRefOut(ApiModel):
    kind: Literal["video", "playlist", "needs_choice"]
    video_id: str | None
    playlist_id: str | None


class SearchOut(ApiModel):
    youtube: YoutubeRefOut | None
    tracks: list[TrackOut]
    artists: list[ArtistOut]
    albums: list[AlbumOut]
    playlists: list[PlaylistOut]


class SoundSearchOut(ApiModel):
    # not_analyzed: no song has a fingerprint yet; not_ready: the analyzer has not brought the text half;
    # off: switched off on this server.
    status: Literal["ready", "not_analyzed", "not_ready", "off"]
    tracks: list[TrackOut]


def _escape_like(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _track_options() -> tuple[Any, ...]:
    return (
        selectinload(Track.artist),
        selectinload(Track.album),
        selectinload(Track.added_by_user),
    )


def ranked_outs(db: Session, ids: list[int], user: User) -> list[TrackOut]:
    """The tracks in the order of the ids."""
    if not ids:
        return []
    tracks = list(db.scalars(select(Track).where(Track.id.in_(ids)).options(*_track_options())))
    rank = {track_id: index for index, track_id in enumerate(ids)}
    tracks.sort(key=lambda track: rank[track.id])
    return track_outs(db, tracks, user)


def _search_tracks(db: Session, query: str, limit: int, user: User) -> list[TrackOut]:
    ids = catalog.search_track_ids(db, user.id, query, limit)
    if len(ids) < limit:
        ids += catalog.search_track_ids_fuzzy(
            db, user.id, query, limit - len(ids), exclude=ids, careful=bool(ids)
        )
    return ranked_outs(db, ids, user)


def _search_artists(db: Session, query: str, normalized: str, limit: int, user: User) -> list[ArtistOut]:
    counts = (
        select(Track.artist_id, func.count(Track.id).label("track_count"))
        .where(in_library(user.id))
        .group_by(Track.artist_id)
        .subquery()
    )
    statement = (
        select(Artist)
        .join(counts, Artist.id == counts.c.artist_id)
        .where(Artist.name_normalized.like(f"%{normalized}%"))
        .order_by(
            case((Artist.name_normalized.like(f"{normalized}%"), 0), else_=1),
            Artist.name.collate("NOCASE"),
            Artist.id,
        )
        .limit(limit)
    )
    artists = list(db.scalars(statement))
    if len(artists) < limit:
        fuzzy = FuzzyQuery(query, careful=bool(artists))
        found = {artist.id for artist in artists}
        scored: list[tuple[int, Artist]] = []
        for artist in db.scalars(select(Artist).join(counts, Artist.id == counts.c.artist_id)):
            score = fuzzy.score(artist.name) if artist.id not in found else None
            if score is not None:
                scored.append((score, artist))
        scored.sort(key=lambda pair: (pair[1].name.casefold(), pair[1].id))
        artists += closest(scored, limit - len(artists))
    return artist_outs(db, artists, user)


def _search_albums(db: Session, query: str, normalized: str, limit: int, user: User) -> list[AlbumOut]:
    counts = (
        select(Track.album_id, func.count(Track.id).label("track_count"))
        .where(in_library(user.id))
        .group_by(Track.album_id)
        .subquery()
    )
    statement = (
        select(Album)
        .join(counts, Album.id == counts.c.album_id)
        .where(Album.title_normalized.like(f"%{normalized}%"))
        .order_by(
            case((Album.title_normalized.like(f"{normalized}%"), 0), else_=1),
            Album.title.collate("NOCASE"),
            Album.id,
        )
        .limit(limit)
    )
    albums = list(db.scalars(statement))
    if len(albums) < limit:
        fuzzy = FuzzyQuery(query, careful=bool(albums))
        found = {album.id for album in albums}
        scored: list[tuple[int, Album]] = []
        candidates = (
            select(Album).join(counts, Album.id == counts.c.album_id).options(selectinload(Album.artist))
        )
        for album in db.scalars(candidates):
            # The artist's name helps to find an album, but alone it does not list all albums.
            if album.id in found or not fuzzy.touches(album.title):
                continue
            score = fuzzy.score(album.title, album.artist.name)
            if score is not None:
                scored.append((score, album))
        scored.sort(key=lambda pair: (pair[1].title.casefold(), pair[1].id))
        albums += closest(scored, limit - len(albums))
    return album_outs(db, albums, user)


def _search_playlists(db: Session, query: str, limit: int, user: User) -> list[PlaylistOut]:
    pattern = f"%{_escape_like(query.lower())}%"
    visible = or_(Playlist.owner_id == user.id, Playlist.visibility.in_(("shared", "collaborative")))
    statement = (
        select(Playlist)
        .where(visible, Playlist.name.ilike(pattern, escape="\\"))
        .order_by(Playlist.updated_at.desc(), Playlist.id.desc())
        .limit(limit)
    )
    playlists = list(db.scalars(statement))
    if len(playlists) < limit:
        fuzzy = FuzzyQuery(query, careful=bool(playlists))
        found = {playlist.id for playlist in playlists}
        scored: list[tuple[int, Playlist]] = []
        for playlist in db.scalars(select(Playlist).where(visible)):
            score = fuzzy.score(playlist.name) if playlist.id not in found else None
            if score is not None:
                scored.append((score, playlist))
        scored.sort(key=lambda pair: (pair[1].updated_at, pair[1].id), reverse=True)
        playlists += closest(scored, limit - len(playlists))
    return playlist_outs(db, playlists, user)


@router.get("", response_model=SearchOut)
def search(
    q: str = "",
    limit: int = Query(DEFAULT_LIMIT, ge=1, le=MAX_LIMIT),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SearchOut:
    query = q.strip()
    if not query:
        return SearchOut(youtube=None, tracks=[], artists=[], albums=[], playlists=[])
    try:
        ref = parse_youtube_url(query)
    except UrlError:
        ref = None
    if ref is not None:
        return SearchOut(
            youtube=YoutubeRefOut(kind=ref.kind, video_id=ref.video_id, playlist_id=ref.playlist_id),
            tracks=[],
            artists=[],
            albums=[],
            playlists=[],
        )
    normalized = catalog.normalize_name(query)
    return SearchOut(
        youtube=None,
        tracks=_search_tracks(db, query, limit, user),
        artists=_search_artists(db, query, normalized, limit, user) if normalized else [],
        albums=_search_albums(db, query, normalized, limit, user) if normalized else [],
        playlists=_search_playlists(db, query, limit, user),
    )


@router.get("/sound", response_model=SoundSearchOut)
def search_sound(
    request: Request,
    background: BackgroundTasks,
    q: str = Query("", max_length=300),
    limit: int = Query(DEFAULT_LIMIT, ge=1, le=MAX_LIMIT),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SoundSearchOut:
    """Songs that sound like the description, the best first. Text and results stay on the server."""
    settings: Settings = request.app.state.settings
    hub: SoundHub = request.app.state.sound
    encoder: TextEncoder = request.app.state.text_encoder
    if not settings.sound_search:
        return SoundSearchOut(status="off", tracks=[])
    active = hub.active(db)
    if not active:
        return SoundSearchOut(status="not_analyzed", tracks=[])
    models = [model for model in active if has_text_half(settings, model.key)]
    if not models:
        return SoundSearchOut(status="not_ready", tracks=[])
    text = " ".join(q.split())
    if not text:
        return SoundSearchOut(status="ready", tracks=[])
    # Loading the models takes seconds; gives the database connection back for that time.
    db.commit()
    targets = encoder.encode(text, models)
    if model_to_encode(db, settings, hub) is not None:
        background.add_task(encode_descriptions, request.app.state.sessionmaker, settings, hub, encoder)
    return SoundSearchOut(status="ready", tracks=ranked_outs(db, hub.rank(db, user.id, targets, limit), user))
