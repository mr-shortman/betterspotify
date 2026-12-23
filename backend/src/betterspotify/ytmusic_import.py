"""Album and artist imports from YouTube Music: one import job with all tracks, metadata
from the YouTube Music catalog, no playlist. Nothing is downloaded here; the worker does that."""

from collections.abc import Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace

from sqlalchemy.orm import Session

from betterspotify.catalog import get_or_create_album, get_or_create_artist, normalize_name, reindex_tracks
from betterspotify.errors import AppError
from betterspotify.importer import refresh_job
from betterspotify.matching import comparable_title
from betterspotify.metadata import title_with_guests
from betterspotify.models import ImportJob, ImportJobItem, Track, User, utcnow
from betterspotify.visibility import usable_tracks
from betterspotify.ytmusic import (
    YtmAlbum,
    YtmArtist,
    YtmRelease,
    YtmTrack,
    YtMusicClient,
    YtMusicError,
)

MAX_IMPORT_RELEASES = 200
FETCH_WORKERS = 4
# Two recordings with the same title count as the same song up to this difference.
SAME_SONG_TOLERANCE_S = 2
UNKNOWN_ARTIST = "Unknown artist"

_ERROR_STATUS = {"ytmusic_not_found": 404, "ytmusic_unavailable": 502, "ytmusic_rate_limited": 503}
_KIND_ORDER = {"album": 0, "ep": 1, "single": 2}
_KIND_LABEL = {"album": "Album", "ep": "EP", "single": "Single"}


@dataclass(frozen=True)
class PlannedTrack:
    track: YtmTrack
    release: YtmRelease
    number: int


def ytmusic_app_error(exc: YtMusicError) -> AppError:
    return AppError(_ERROR_STATUS.get(exc.code, 502), exc.code, exc.detail)


def album_url(browse_id: str) -> str:
    return f"https://music.youtube.com/browse/{browse_id}"


def artist_url(channel_id: str) -> str:
    return f"https://music.youtube.com/channel/{channel_id}"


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


class _Songs:
    """The songs already planned, to find the same recording on another release."""

    def __init__(self) -> None:
        self._durations: dict[str, list[int]] = {}

    @staticmethod
    def _key(track: YtmTrack) -> str:
        return comparable_title(track.title) or track.title.strip().casefold()

    def add(self, track: YtmTrack) -> None:
        if track.duration_s is not None:
            self._durations.setdefault(self._key(track), []).append(track.duration_s)

    def has(self, track: YtmTrack) -> bool:
        duration = track.duration_s
        return duration is not None and any(
            abs(duration - other) <= SAME_SONG_TOLERANCE_S
            for other in self._durations.get(self._key(track), ())
        )


def plan_tracks(albums: Iterable[YtmAlbum]) -> list[PlannedTrack]:
    """Decide which tracks an import takes and under which album: albums first, then EPs,
    then singles. A song of a single is left out when an album or EP already has it, and so is a song of a
    second release with the same title (the library has one album per artist and title). A single or EP
    named like an album gets ` (Single)` / ` (EP)`, so its tracks do not mix into that album."""
    ordered = sorted(albums, key=lambda album: _KIND_ORDER[album.release.kind])
    album_titles = {normalize_name(a.release.title) for a in ordered if a.release.kind == "album"}
    songs = _Songs()
    video_ids: set[str] = set()
    last_number: dict[str, int] = {}
    planned: list[PlannedTrack] = []
    for album in ordered:
        release = album.release
        if release.kind != "album" and normalize_name(release.title) in album_titles:
            release = replace(release, title=f"{release.title} ({_KIND_LABEL[release.kind]})")
        title_key = normalize_name(release.title) or release.title.strip().casefold()
        offset = last_number.get(title_key)
        only_new_songs = release.kind == "single" or offset is not None
        taken: list[YtmTrack] = []
        for index, track in enumerate(album.tracks, start=1):
            if track.youtube_id is not None:
                if track.youtube_id in video_ids or (only_new_songs and songs.has(track)):
                    continue
                video_ids.add(track.youtube_id)
            taken.append(track)
            planned.append(PlannedTrack(track=track, release=release, number=(offset or 0) + index))
        for track in taken:
            songs.add(track)
        last_number[title_key] = (offset or 0) + len(album.tracks)
    return planned


def import_album(db: Session, user: User, album: YtmAlbum, private: bool) -> tuple[ImportJob, list[Track]]:
    release = album.release
    title = f"{release.artists[0]} - {release.title}" if release.artists else release.title
    url = album_url(release.browse_id)
    return _create_job(db, user, url=url, title=title, planned=plan_tracks([album]), private=private)


def import_artist(
    db: Session,
    client: YtMusicClient,
    user: User,
    artist: YtmArtist,
    album_ids: Sequence[str],
    private: bool,
) -> tuple[ImportJob, list[Track]]:
    wanted = set(album_ids)
    releases = [release for release in artist.releases if release.browse_id in wanted]
    if not releases:
        raise AppError(404, "ytmusic_not_found", "The artist has none of these releases")
    planned = plan_tracks(fetch_releases(client, releases))
    url = artist_url(artist.channel_id)
    return _create_job(db, user, url=url, title=artist.name, planned=planned, private=private)


def _new_track(db: Session, user: User, entry: PlannedTrack, youtube_id: str, private: bool) -> Track:
    """The album belongs to the album's artist, the track to its own first artist (compilations, guests)."""
    release, source = entry.release, entry.track
    names = source.artists or release.artists or (UNKNOWN_ARTIST,)
    album_artist = get_or_create_artist(db, (release.artists or names)[0])
    track = Track(
        youtube_id=youtube_id,
        title=title_with_guests(source.title, names[0]),
        artist=get_or_create_artist(db, names[0]),
        album=get_or_create_album(db, album_artist, release.title, release.year),
        track_number=entry.number,
        year=release.year,
        duration_s=source.duration_s,
        status="pending",
        needs_metadata=False,
        source_title=source.title,
        source_channel=f"{names[0]} - Topic",
        added_by=user.id,
        added_at=utcnow(),
        private_to=user.id if private else None,
    )
    db.add(track)
    db.flush()
    return track


def _complete_album(db: Session, track: Track, entry: PlannedTrack) -> bool:
    """Put a library track without an album into this one and number it; other metadata stays as it is.
    Returns whether anything changed."""
    release = entry.release
    if track.album is None:
        album_artist = get_or_create_artist(db, release.artists[0]) if release.artists else track.artist
        track.album = get_or_create_album(db, album_artist, release.title, release.year)
    elif track.track_number is not None or normalize_name(track.album.title) != normalize_name(release.title):
        return False
    track.track_number = entry.number
    return True


def _create_job(
    db: Session, user: User, *, url: str, title: str, planned: Sequence[PlannedTrack], private: bool
) -> tuple[ImportJob, list[Track]]:
    """One job with an item per track: library tracks are reused, failed ones reset, new ones created as
    `pending`, unavailable ones skipped. Commits; returns the job and the created or reset tracks."""
    if not any(entry.track.youtube_id is not None for entry in planned):
        raise AppError(422, "empty_playlist", "There are no tracks that can be imported")
    job = ImportJob(
        user_id=user.id,
        url=url,
        type="playlist",
        title=title,
        status="queued",
        private=private,
        created_at=utcnow(),
    )
    db.add(job)
    db.flush()
    ids = [entry.track.youtube_id for entry in planned if entry.track.youtube_id is not None]
    existing = usable_tracks(db, user.id, ids, private)
    created_or_reset: list[Track] = []
    changed_ids: list[int] = []
    for position, entry in enumerate(planned):
        youtube_id = entry.track.youtube_id
        track = existing.get(youtube_id) if youtube_id is not None else None
        if youtube_id is None:
            item_status = "skipped"
        elif track is None:
            track = _new_track(db, user, entry, youtube_id, private)
            created_or_reset.append(track)
            changed_ids.append(track.id)
            item_status = "queued"
        else:
            # A private import changes nothing that others see.
            if (track.private_to is not None or not private) and _complete_album(db, track, entry):
                changed_ids.append(track.id)
            item_status = "reused"
            if track.status == "failed":
                track.status = "pending"
                track.error_code = None
                track.error = None
                created_or_reset.append(track)
                item_status = "queued"
        db.add(
            ImportJobItem(
                job_id=job.id,
                position=position,
                youtube_id=youtube_id or "",
                title=entry.track.title,
                track_id=track.id if track is not None else None,
                status=item_status,
            )
        )
    db.flush()
    refresh_job(job)
    reindex_tracks(db, changed_ids)
    db.commit()
    return job, created_or_reset
