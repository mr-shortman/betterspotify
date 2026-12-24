"""Which releases of a YouTube Music artist the library of a user already has.

The list of an artist does not say which songs a release contains, and asking for all of them takes minutes.
So the server remembers the songs of every release it reads anyway, and looks up in the background only those
of which the library seems to have something."""

import logging
import threading
from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from typing import Literal

from sqlalchemy import or_, select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.orm import Session, joinedload

from homejam.catalog import normalize_name
from homejam.events import EventBus, changed
from homejam.matching import comparable_title
from homejam.models import Album, Artist, Track, YtMusicReleaseTracks, utcnow
from homejam.visibility import ID_CHUNK, in_library
from homejam.ytmusic import YtmAlbum, YtmArtist, YtmRelease, YtmTrack, YtMusicClient, YtMusicError

logger = logging.getLogger(__name__)

Imported = Literal["all", "some"]

# Two recordings with the same title count as the same song up to this difference.
SAME_SONG_TOLERANCE_S = 2
# Releases with songs that are not available, for example not yet, are read again after this time.
INCOMPLETE_FOR = timedelta(days=1)
# So many are looked up between two messages to the user.
LOOKUP_STEP = 12
FETCH_WORKERS = 4


def title_key(title: str) -> str:
    return normalize_name(title) or title.strip().casefold()


class Songs:
    """Finds the same recording on another release: there it has another id."""

    def __init__(self) -> None:
        self._durations: dict[str, list[int]] = {}

    @staticmethod
    def _key(title: str) -> str:
        return comparable_title(title) or title.strip().casefold()

    def add(self, title: str, duration_s: int | None) -> None:
        if duration_s is not None:
            self._durations.setdefault(self._key(title), []).append(duration_s)

    def has(self, title: str, duration_s: int | None) -> bool:
        return duration_s is not None and any(
            abs(duration_s - other) <= SAME_SONG_TOLERANCE_S
            for other in self._durations.get(self._key(title), ())
        )

    def has_title(self, title: str) -> bool:
        return self._key(title) in self._durations


class ArtistLibrary:
    """What a user has of an artist. Songs that could not be loaded do not count: an import tries again."""

    def __init__(self, db: Session, user_id: int, name: str) -> None:
        self.songs = Songs()
        self.album_titles: set[str] = set()
        self.youtube_ids: set[str | None] = set()
        artists = select(Artist.id).where(Artist.name_normalized == title_key(name))
        albums = select(Album.id).where(Album.artist_id.in_(artists))
        tracks = db.scalars(
            select(Track)
            .where(or_(Track.artist_id.in_(artists), Track.album_id.in_(albums)))
            .where(in_library(user_id), Track.status != "failed")
            .options(joinedload(Track.album))
        )
        for track in tracks:
            self.youtube_ids |= {track.youtube_id, track.source_id}
            # Users may have changed the title.
            for title in {track.title, track.source_title}:
                self.songs.add(title, track.duration_s)
            if track.album is not None:
                self.album_titles.add(title_key(track.album.title))

    def has_elsewhere(self, track: YtmTrack) -> bool:
        """Whether the song is there, but not from this source."""
        return self.songs.has(track.title, track.duration_s) and track.youtube_id not in self.youtube_ids

    def may_have(self, release: YtmRelease) -> bool:
        """Whether something of the release seems to be there."""
        key = title_key(release.title)
        # The second one is how an import names a single or EP next to an album with the same title.
        return (
            key in self.album_titles
            or f"{key} {release.kind}" in self.album_titles
            or self.songs.has_title(release.title)
        )


def fetch_releases(client: YtMusicClient, releases: Sequence[YtmRelease]) -> list[YtmAlbum]:
    """The track lists of all releases, a few at a time; releases that no longer exist are left out."""

    def load(release: YtmRelease) -> YtmAlbum | None:
        try:
            return YtmAlbum(release=release, tracks=client.release_tracks(release))
        except YtMusicError as exc:
            if exc.code == "ytmusic_not_found":
                return None
            raise

    with ThreadPoolExecutor(max_workers=FETCH_WORKERS) as pool:
        return [album for album in pool.map(load, releases) if album is not None]


def _present_ids(db: Session, user_id: int, youtube_ids: Iterable[str]) -> set[str]:
    ids = sorted(set(youtube_ids))
    present: set[str] = set()
    for start in range(0, len(ids), ID_CHUNK):
        for column in (Track.youtube_id, Track.source_id):
            rows = db.scalars(
                select(column).where(
                    column.in_(ids[start : start + ID_CHUNK]), in_library(user_id), Track.status != "failed"
                )
            )
            present.update(youtube_id for youtube_id in rows if youtube_id is not None)
    return present


def remember_releases(db: Session, albums: Iterable[YtmAlbum]) -> None:
    """Keep the songs of releases that were read; writes only what is new. The caller commits."""
    now = utcnow()
    for album in albums:
        tracks = [[track.youtube_id, track.title, track.duration_s] for track in album.tracks]
        row = db.get(YtMusicReleaseTracks, album.release.browse_id)
        if row is not None and row.tracks == tracks and not _is_outdated(row):
            continue
        values = {"tracks": tracks, "fetched_at": now}
        # Two requests may read the same release at the same time.
        statement = insert(YtMusicReleaseTracks).values(browse_id=album.release.browse_id, **values)
        db.execute(statement.on_conflict_do_update(index_elements=["browse_id"], set_=values))


def _is_outdated(row: YtMusicReleaseTracks) -> bool:
    complete = bool(row.tracks) and all(youtube_id is not None for youtube_id, *_ in row.tracks)
    return not complete and row.fetched_at < utcnow() - INCOMPLETE_FOR


def imported_releases(
    db: Session, user_id: int, artist: YtmArtist
) -> tuple[dict[str, Imported], list[YtmRelease]]:
    """What the user has of the releases, by browse id, and the releases that have to be read to know it.
    Songs of a single also count when an album has them, like in an import (`plan_tracks`)."""
    library = ArtistLibrary(db, user_id, artist.name)
    ids = [release.browse_id for release in artist.releases]
    rows = db.scalars(select(YtMusicReleaseTracks).where(YtMusicReleaseTracks.browse_id.in_(ids)))
    known = {row.browse_id: row for row in rows}
    present = _present_ids(
        db, user_id, (youtube_id for row in known.values() for youtube_id, *_ in row.tracks if youtube_id)
    )
    same_title = Counter((release.kind, title_key(release.title)) for release in artist.releases)
    imported: dict[str, Imported] = {}
    unknown: list[YtmRelease] = []
    for release in artist.releases:
        row = known.get(release.browse_id)
        if (row is None or _is_outdated(row)) and library.may_have(release):
            unknown.append(release)
        if row is None:
            continue
        elsewhere = release.kind == "single" or same_title[release.kind, title_key(release.title)] > 1
        available = [track for track in row.tracks if track[0] is not None]
        there = sum(
            youtube_id in present or (elsewhere and library.songs.has(title, duration_s))
            for youtube_id, title, duration_s in available
        )
        if there:
            imported[release.browse_id] = "all" if there == len(available) else "some"
    return imported, unknown


class ReleaseLookup:
    """Reads releases in the background. The user hears of the results as a change of the library."""

    def __init__(self, sessionmaker: Callable[[], Session], bus: EventBus) -> None:
        self._sessionmaker = sessionmaker
        self._bus = bus
        self._lock = threading.Lock()
        self._running: set[str] = set()

    def run(self, client: YtMusicClient, user_id: int, releases: Sequence[YtmRelease]) -> None:
        """Blocks until all are read, except those that another call reads already."""
        with self._lock:
            mine = [release for release in releases if release.browse_id not in self._running]
            self._running.update(release.browse_id for release in mine)
        try:
            for start in range(0, len(mine), LOOKUP_STEP):
                self._read(client, mine[start : start + LOOKUP_STEP])
                self._bus.publish(changed("library", user_id))
        except YtMusicError as exc:
            # The next visit of the page tries again.
            logger.info("Releases could not be looked up: %s", exc.code)
        finally:
            with self._lock:
                self._running.difference_update(release.browse_id for release in mine)

    def _read(self, client: YtMusicClient, releases: Sequence[YtmRelease]) -> None:
        found = {album.release.browse_id: album for album in fetch_releases(client, releases)}
        with self._sessionmaker() as db:
            # Those that do not exist any more are kept without songs, so nobody asks for them again at once.
            remember_releases(
                db, (found.get(release.browse_id, YtmAlbum(release, ())) for release in releases)
            )
            db.commit()
