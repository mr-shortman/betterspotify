"""Search over tracks, artists, albums and playlists; YouTube link detection first (SPEC §6.2, appendix B)."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session, selectinload

from betterspotify import catalog
from betterspotify.db import get_db
from betterspotify.models import Album, Artist, Playlist, Track, User
from betterspotify.playlists import PlaylistOut, playlist_outs
from betterspotify.schemas import (
    AlbumOut,
    ApiModel,
    ArtistOut,
    TrackOut,
    album_outs,
    artist_outs,
    track_outs,
)
from betterspotify.security import current_user
from betterspotify.youtube_url import UrlError, parse_youtube_url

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


def _escape_like(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _fuzzy_enabled(normalized: str) -> bool:
    return len(normalized.replace(" ", "")) >= 3


def _track_options() -> tuple[Any, ...]:
    return (
        selectinload(Track.artist),
        selectinload(Track.album),
        selectinload(Track.added_by_user),
    )


def _search_tracks(db: Session, query: str, normalized: str, limit: int, user: User) -> list[TrackOut]:
    ids = catalog.search_track_ids(db, query, limit)
    if len(ids) < limit and _fuzzy_enabled(normalized):
        ids += catalog.search_track_ids_fuzzy(db, query, limit - len(ids), exclude=ids)
    if not ids:
        return []
    tracks = list(db.scalars(select(Track).where(Track.id.in_(ids)).options(*_track_options())))
    rank = {track_id: index for index, track_id in enumerate(ids)}
    tracks.sort(key=lambda track: rank[track.id])
    return track_outs(db, tracks, user)


def _search_artists(db: Session, normalized: str, limit: int) -> list[ArtistOut]:
    counts = (
        select(Track.artist_id, func.count(Track.id).label("track_count"))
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
    if len(artists) < limit and _fuzzy_enabled(normalized):
        threshold = catalog.fuzzy_threshold(normalized)
        found = {artist.id for artist in artists}
        scored: list[tuple[int, Artist]] = []
        for artist in db.scalars(select(Artist).join(counts, Artist.id == counts.c.artist_id)):
            if artist.id in found:
                continue
            distance = catalog.levenshtein(normalized, artist.name_normalized)
            if distance <= threshold:
                scored.append((distance, artist))
        scored.sort(key=lambda pair: (pair[0], pair[1].name.casefold(), pair[1].id))
        artists.extend(artist for _, artist in scored[: limit - len(artists)])
    return artist_outs(db, artists)


def _search_albums(db: Session, normalized: str, limit: int) -> list[AlbumOut]:
    counts = (
        select(Track.album_id, func.count(Track.id).label("track_count")).group_by(Track.album_id).subquery()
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
    if len(albums) < limit and _fuzzy_enabled(normalized):
        threshold = catalog.fuzzy_threshold(normalized)
        found = {album.id for album in albums}
        scored: list[tuple[int, Album]] = []
        for album in db.scalars(select(Album).join(counts, Album.id == counts.c.album_id)):
            if album.id in found:
                continue
            distance = catalog.levenshtein(normalized, album.title_normalized)
            if distance <= threshold:
                scored.append((distance, album))
        scored.sort(key=lambda pair: (pair[0], pair[1].title.casefold(), pair[1].id))
        albums.extend(album for _, album in scored[: limit - len(albums)])
    return album_outs(db, albums)


def _search_playlists(db: Session, query: str, normalized: str, limit: int, user: User) -> list[PlaylistOut]:
    pattern = f"%{_escape_like(query.lower())}%"
    visible = or_(Playlist.owner_id == user.id, Playlist.visibility.in_(("shared", "collaborative")))
    statement = (
        select(Playlist)
        .where(visible, Playlist.name.ilike(pattern, escape="\\"))
        .order_by(Playlist.updated_at.desc(), Playlist.id.desc())
        .limit(limit)
    )
    playlists = list(db.scalars(statement))
    if len(playlists) < limit and _fuzzy_enabled(normalized):
        threshold = catalog.fuzzy_threshold(normalized)
        found = {playlist.id for playlist in playlists}
        scored: list[tuple[int, Playlist]] = []
        for playlist in db.scalars(select(Playlist).where(visible)):
            if playlist.id in found:
                continue
            distance = catalog.levenshtein(normalized, catalog.normalize_name(playlist.name))
            if distance <= threshold:
                scored.append((distance, playlist))
        scored.sort(key=lambda pair: (pair[1].updated_at, pair[1].id), reverse=True)
        scored.sort(key=lambda pair: pair[0])
        playlists.extend(playlist for _, playlist in scored[: limit - len(playlists)])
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
        tracks=_search_tracks(db, query, normalized, limit, user),
        artists=_search_artists(db, normalized, limit) if normalized else [],
        albums=_search_albums(db, normalized, limit) if normalized else [],
        playlists=_search_playlists(db, query, normalized, limit, user),
    )
