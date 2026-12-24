"""The covers of tracks: which ones a track can have, and changing them.

`Track.cover_id` names the picture. The one that came with the audio has the id of the audio (`youtube_id`)
and stays on the server when another one is chosen, so it can always be taken back. An uploaded or loaded
picture gets an id made of its content: a new picture is a new address, and no cache can show the old one."""

import hashlib
import os
import re
import secrets
from base64 import urlsafe_b64encode
from collections.abc import Sequence
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from homejam import catalog, media, paths
from homejam.config import Settings
from homejam.cover_color import set_cover_color
from homejam.errors import AppError
from homejam.matching import comparable_title, default_query, normalize_text, similarity
from homejam.models import Track, User
from homejam.pictures import is_supported_picture, picture_file
from homejam.schemas import ApiModel
from homejam.spotify import HttpFetch
from homejam.visibility import in_library, visible_to
from homejam.ytmusic import YtmRelease, YtMusicClient

MAX_CHOICES = 24
# How alike the titles of two songs or albums have to be.
_SIMILAR = 0.85
# Where YouTube Music keeps its pictures. The server loads nothing from anywhere else.
_PICTURE_HOSTS = re.compile(r"(?:[a-z0-9-]+\.)*(?:googleusercontent\.com|ggpht\.com|ytimg\.com)")
# `=w226-h226-l90-rj` at the end is the size.
_PICTURE_SIZE = re.compile(r"=[whs]\d[\w-]*$")


class CoverChoiceOut(ApiModel):
    """A cover on the server: `/api/covers/{cover_id}?original=true`."""

    cover_id: str
    # `original` came with the audio, `album` is the one of another song of the album (`title`), `current` was
    # uploaded or loaded for this track.
    kind: Literal["original", "album", "current"]
    title: str


class FoundCoverOut(ApiModel):
    """A cover on YouTube Music."""

    url: str
    kind: Literal["album", "ep", "single", "song"]
    title: str
    artist: str
    year: int | None


def album_tracks(db: Session, track: Track, user: User) -> list[Track]:
    """The songs of its album in the library of the user, always with the track itself."""
    if track.album_id is None:
        return [track]
    statement = (
        select(Track)
        .where(Track.album_id == track.album_id, in_library(user.id), Track.id != track.id)
        .order_by(Track.track_number.is_(None), Track.track_number, Track.id)
    )
    return [track, *db.scalars(statement)]


def _has_files(settings: Settings, cover_id: str) -> bool:
    return all(
        paths.absolute(settings, paths.cover_rel_path(cover_id, size)).is_file() for size in paths.COVER_SIZES
    )


def cover_choices(db: Session, settings: Settings, track: Track, user: User) -> list[CoverChoiceOut]:
    """The covers on the server that suit the track, the one it has included."""
    found: dict[str, CoverChoiceOut] = {}

    def add(cover_id: str | None, kind: Literal["original", "album", "current"], title: str) -> None:
        if cover_id is not None and cover_id not in found and _has_files(settings, cover_id):
            found[cover_id] = CoverChoiceOut(cover_id=cover_id, kind=kind, title=title)

    add(track.youtube_id, "original", track.title)
    add(track.source_id, "original", track.title)
    others = album_tracks(db, track, user)[1:]
    for other in others:
        if len(found) < MAX_CHOICES:
            add(other.cover_id, "album", other.title)
    add(track.cover_id, "current", track.title)
    return list(found.values())


def search_covers(client: YtMusicClient, track: Track) -> list[FoundCoverOut]:
    """Pictures of the releases that have the song, and of its album. Raises `YtMusicError`."""
    artist = track.artist.name
    found: dict[str, FoundCoverOut] = {}

    def add(
        url: str | None, kind: Literal["album", "ep", "single", "song"], title: str, year: int | None
    ) -> None:
        if url is not None and _is_picture_url(url):
            found.setdefault(
                _large(url), FoundCoverOut(url=url, kind=kind, title=title, artist=artist, year=year)
            )

    query = default_query(track.title, [artist])
    releases: list[YtmRelease] = []
    if track.album is not None:
        album = comparable_title(track.album.title)
        releases += [
            release
            for release in client.search_albums(f"{artist} {track.album.title}")
            if similarity(album, comparable_title(release.title)) >= _SIMILAR
        ]
    title = comparable_title(track.title)
    # The single of the song has its name.
    releases += [
        release
        for release in client.search_albums(query)
        if release.kind != "album" and similarity(title, comparable_title(release.title)) >= _SIMILAR
    ]
    for release in releases:
        if _has_artist(release.artists, artist):
            add(release.thumbnail_url, release.kind, release.title, release.year)
    for song in client.search_songs(query):
        if similarity(title, comparable_title(song.title)) >= _SIMILAR and _has_artist(song.artists, artist):
            add(song.thumbnail_url, "song", song.album or song.title, None)
    return list(found.values())[:MAX_CHOICES]


def _has_artist(names: Sequence[str], artist: str) -> bool:
    wanted = normalize_text(artist)
    return any(similarity(wanted, normalize_text(name)) >= _SIMILAR for name in names)


def _is_picture_url(url: str) -> bool:
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return False
    if parts.scheme != "https" or port not in (None, 443) or parts.username or parts.password:
        return False
    return _PICTURE_HOSTS.fullmatch(parts.hostname or "") is not None


def _large(url: str) -> str:
    return _PICTURE_SIZE.sub("=w600-h600-l90-rj", url)


def load_picture(fetch: HttpFetch, url: str) -> bytes:
    """A picture of YouTube Music, in the size of a large cover."""
    if not _is_picture_url(url):
        raise AppError(400, "invalid_image", "The picture has to come from YouTube Music")
    try:
        status, data = fetch("GET", _large(url), {}, None)
    except OSError as exc:
        raise AppError(502, "cover_download_failed", "The picture could not be loaded") from exc
    if status != 200 or not is_supported_picture(data):
        raise AppError(502, "cover_download_failed", "The picture could not be loaded")
    return data


def save_cover(settings: Settings, data: bytes) -> str:
    """Store a picture as a cover; returns its id."""
    folder = paths.tmp_dir(settings)
    parts: dict[int, Path] = {}
    name = secrets.token_hex(8)
    try:
        with picture_file(settings, data) as picture:
            for size in paths.COVER_SIZES:
                parts[size] = folder / f"cover_{name}_{size}.jpg"
                media.square_jpeg(picture, parts[size], size)
        digest = hashlib.sha256(parts[600].read_bytes()).digest()
        # In the form of a YouTube id, because bridges and apps expect one.
        cover_id = urlsafe_b64encode(digest).decode()[:11]
        for size, part in parts.items():
            target = paths.absolute(settings, paths.cover_rel_path(cover_id, size))
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(part, target)
    except media.MediaError as exc:
        raise AppError(400, "invalid_image", "Cover image could not be processed") from exc
    finally:
        for part in parts.values():
            part.unlink(missing_ok=True)
    return cover_id


def check_cover(db: Session, settings: Settings, cover_id: str, user: User) -> None:
    """A user can choose every cover of a track they see."""
    seen = select(Track.id).where(
        or_(Track.cover_id == cover_id, Track.youtube_id == cover_id, Track.source_id == cover_id),
        visible_to(user.id),
    )
    if db.scalar(seen.limit(1)) is None or not _has_files(settings, cover_id):
        raise AppError(404, "cover_not_found", "Cover not found")


def set_cover(db: Session, settings: Settings, tracks: Sequence[Track], cover_id: str | None) -> list[Track]:
    """All of the tracks show this cover, or none. Commits, then deletes pictures that nobody needs any more;
    returns the tracks that changed."""
    changed = [track for track in tracks if track.cover_id != cover_id]
    if not changed:
        return []
    old_files = catalog.own_files(db, settings, changed)
    first, *others = changed
    for track in changed:
        track.cover_id = cover_id
    set_cover_color(settings, first)
    for track in others:
        track.cover_hue = first.cover_hue
        track.cover_saturation = first.cover_saturation
    db.commit()
    for file in set(old_files) - set(catalog.own_files(db, settings, changed)):
        file.unlink(missing_ok=True)
    return changed
