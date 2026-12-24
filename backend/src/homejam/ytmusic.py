"""YouTube Music catalog: search, albums, artist discographies and radios through the anonymous
web client's JSON API (`/youtubei/v1`). Only catalog data is read here; the audio goes through
`downloader.py`. Unofficial: when YouTube changes the format, calls fail with `ytmusic_unavailable`."""

import json
import logging
import re
import threading
import time
import urllib.error
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any, Literal, Protocol, TypeVar, cast

from homejam.spotify import HttpFetch, urllib_fetch
from homejam.youtube_url import VIDEO_ID_RE

logger = logging.getLogger(__name__)

T = TypeVar("T")

ReleaseKind = Literal["album", "ep", "single"]

ALBUM_ID_RE = re.compile(r"^MPREb_[A-Za-z0-9_-]{4,40}$")
CHANNEL_ID_RE = re.compile(r"^UC[A-Za-z0-9_-]{22}$")
MAX_RELEASES = 1000
CACHE_TTL_S = 600
CACHE_MAX_ENTRIES = 500
# Limits of all catalog requests together. YouTube documents none, so these are cautious guesses.
REQUEST_BURST = 60
REQUESTS_PER_S = 4.0
# Bulk requests (artist imports) leave this much of the burst to searches and album pages.
BULK_RESERVE = 12
# No requests for this long after YouTube blocked one; doubled each time the next try is blocked too.
BLOCK_PAUSE_S = 300.0
MAX_BLOCK_PAUSE_S = 3600.0

_API_URL = "https://music.youtube.com/youtubei/v1/{endpoint}?prettyPrint=false"
_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"
# Search filters of the web client ("Songs", "Albums", "Artists" chips).
_SONGS_FILTER = "EgWKAQIIAWoMEA4QChADEAQQCRAF"
_ALBUMS_FILTER = "EgWKAQIYAWoMEA4QChADEAQQCRAF"
_ARTISTS_FILTER = "EgWKAQIgAWoMEA4QChADEAQQCRAF"
_RETRY_DELAYS_S = (1.0, 2.0)
_MAX_PAGES = 50
# Asks for the radio that plays album recordings; without it there are more copies by others.
_RADIO_PARAMS = "wAEB"
_RADIO_SONG = "MUSIC_VIDEO_TYPE_ATV"
# Songs, official music videos and songs that a label uploaded. What users uploaded names them as the artist.
_RADIO_TYPES = frozenset({_RADIO_SONG, "MUSIC_VIDEO_TYPE_OMV", "MUSIC_VIDEO_TYPE_OFFICIAL_SOURCE_MUSIC"})
_KINDS: dict[str, ReleaseKind] = {"album": "album", "ep": "ep", "single": "single"}
_SEGMENT_SEPARATOR = "•"
_NAME_SEPARATORS = frozenset({",", "&", ""})
_DURATION_RE = re.compile(r"^(?:(\d+):)?(\d{1,2}):(\d{2})$")
_YEAR_RE = re.compile(r"^(?:19|20)\d{2}$")


class YtMusicError(Exception):
    """`code` is `ytmusic_unavailable`, `ytmusic_rate_limited` or `ytmusic_not_found`."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail


@dataclass(frozen=True)
class YtmTrack:
    youtube_id: str | None  # None: listed but not available
    title: str
    artists: tuple[str, ...]
    album: str | None
    duration_s: int | None
    thumbnail_url: str | None
    artist_ids: tuple[str | None, ...] = ()  # channel ids, in the order of `artists`


@dataclass(frozen=True)
class YtmRelease:
    browse_id: str
    playlist_id: str | None  # the playlist with the album's audio tracks
    title: str
    artists: tuple[str, ...]
    kind: ReleaseKind
    year: int | None
    thumbnail_url: str | None
    artist_ids: tuple[str | None, ...] = ()  # channel ids, in the order of `artists`


@dataclass(frozen=True)
class YtmAlbum:
    release: YtmRelease
    tracks: tuple[YtmTrack, ...]


@dataclass(frozen=True)
class YtmArtistRef:
    channel_id: str
    name: str
    thumbnail_url: str | None


@dataclass(frozen=True)
class YtmArtist:
    channel_id: str
    name: str
    releases: tuple[YtmRelease, ...]
    truncated: bool


@dataclass(frozen=True)
class YtmSearchResult:
    songs: tuple[YtmTrack, ...]
    albums: tuple[YtmRelease, ...]
    artists: tuple[YtmArtistRef, ...]


@dataclass(frozen=True)
class YtmRadioSong:
    track: YtmTrack
    # A music video: its title is what somebody typed, and it names no album.
    is_video: bool


@dataclass(frozen=True)
class YtmRadioPage:
    songs: tuple[YtmRadioSong, ...]
    # What `radio_page` needs for the next songs; None at the end.
    next: tuple[str, str | None] | None


class YtMusicClient(Protocol):
    def search(self, query: str) -> YtmSearchResult: ...

    def search_songs(self, query: str) -> tuple[YtmTrack, ...]: ...

    def search_albums(self, query: str) -> tuple[YtmRelease, ...]: ...

    def album(self, browse_id: str) -> YtmAlbum: ...

    def release_tracks(self, release: YtmRelease) -> tuple[YtmTrack, ...]: ...

    def artist(self, channel_id: str) -> YtmArtist: ...

    def radio(self, video_id: str) -> YtmRadioPage: ...

    def radio_page(self, position: tuple[str, str | None]) -> YtmRadioPage: ...


def _find(node: Any, key: str) -> Iterator[Any]:
    """Every value stored under `key`, depth first; matches are not searched any deeper."""
    if isinstance(node, dict):
        for name, value in node.items():
            if name == key:
                yield value
            else:
                yield from _find(value, key)
    elif isinstance(node, list):
        for value in node:
            yield from _find(value, key)


def _runs(text: Any) -> list[dict[str, Any]]:
    runs = text.get("runs") if isinstance(text, dict) else None
    if not isinstance(runs, list):
        return []
    return [run for run in runs if isinstance(run, dict) and isinstance(run.get("text"), str)]


def _joined(text: Any) -> str:
    return " ".join("".join(run["text"] for run in _runs(text)).split())


def _segments(text: Any) -> list[list[str]]:
    """The run texts of a subtitle like `Album • Daft Punk • 2013`, split at the dots."""
    segments: list[list[str]] = [[]]
    for run in _runs(text):
        value = run["text"].strip()
        if value == _SEGMENT_SEPARATOR:
            segments.append([])
        else:
            segments[-1].append(value)
    return [segment for segment in segments if segment]


def _names(segment: list[str]) -> tuple[str, ...]:
    return tuple(name for name in segment if name not in _NAME_SEPARATORS)


def _duration(text: str) -> int | None:
    match = _DURATION_RE.fullmatch(text.strip())
    if match is None:
        return None
    hours, minutes, seconds = match.groups()
    return int(hours or 0) * 3600 + int(minutes) * 60 + int(seconds)


def _year(segments: list[list[str]]) -> int | None:
    for segment in reversed(segments):
        if len(segment) == 1 and _YEAR_RE.fullmatch(segment[0]):
            return int(segment[0])
    return None


def _thumbnail(node: Any) -> str | None:
    """The smallest image of at least 200 px, else the largest one."""
    for thumbnails in _find(node, "thumbnails"):
        images = [
            image
            for image in thumbnails
            if isinstance(image, dict) and str(image.get("url", "")).startswith("https://")
        ]
        if images:
            images.sort(key=lambda image: image.get("width") or 0)
            large = [image for image in images if (image.get("width") or 0) >= 200]
            return cast(str, (large or images[-1:])[0]["url"])
    return None


def _audio_playlist_id(node: Any) -> str | None:
    """The first playlist id that is not a mix (`RD…`)."""
    for playlist_id in _find(node, "playlistId"):
        if isinstance(playlist_id, str) and not playlist_id.startswith("RD"):
            return playlist_id
    return None


def _browse_id(item: dict[str, Any]) -> str:
    endpoint = item.get("navigationEndpoint")
    browse = endpoint.get("browseEndpoint") if isinstance(endpoint, dict) else None
    value = browse.get("browseId") if isinstance(browse, dict) else None
    return value if isinstance(value, str) else ""


def _artist_ids(text: Any, names: tuple[str, ...]) -> tuple[str | None, ...]:
    """The channel each of the names links to; None for a name without a link."""
    ids = {
        run["text"].strip(): channel_id
        for run in _runs(text)
        if CHANNEL_ID_RE.fullmatch(channel_id := _browse_id(run))
    }
    return tuple(ids.get(name) for name in names)


def _columns(row: dict[str, Any], kind: str = "flex") -> list[Any]:
    renderer = f"musicResponsiveListItem{kind.capitalize()}ColumnRenderer"
    texts: list[Any] = []
    for column in row.get(f"{kind}Columns") or []:
        content = next(_find(column, renderer), None)
        texts.append(content.get("text") if isinstance(content, dict) else None)
    return texts


def _row_video_id(row: dict[str, Any]) -> str | None:
    data = row.get("playlistItemData")
    video_id = data.get("videoId") if isinstance(data, dict) else None
    if isinstance(video_id, str) and VIDEO_ID_RE.fullmatch(video_id):
        return video_id
    return None


def _rows(node: Any) -> Iterator[dict[str, Any]]:
    for row in _find(node, "musicResponsiveListItemRenderer"):
        if isinstance(row, dict):
            yield row


def _parse_song(row: dict[str, Any]) -> YtmTrack | None:
    """A row of the song search: title, then `artists • album • duration` (the album may be missing)."""
    columns = _columns(row)
    video_id = _row_video_id(row)
    if video_id is None or len(columns) < 2:
        return None
    title = _joined(columns[0])
    segments = _segments(columns[1])
    if not title or not segments:
        return None
    album = next(
        (run["text"].strip() for run in _runs(columns[1]) if ALBUM_ID_RE.fullmatch(_browse_id(run))), None
    )
    artists = _names(segments[0])
    return YtmTrack(
        youtube_id=video_id,
        title=title,
        artists=artists,
        album=album,
        duration_s=_duration(segments[-1][0]),
        thumbnail_url=_thumbnail(row.get("thumbnail")),
        artist_ids=_artist_ids(columns[1], artists),
    )


def _parse_playlist_track(row: dict[str, Any], release: YtmRelease) -> YtmTrack | None:
    columns = _columns(row)
    title = _joined(columns[0]) if columns else ""
    if not title:
        return None
    segments = _segments(columns[1]) if len(columns) > 1 else []
    durations = [value for column in _columns(row, "fixed") if (value := _duration(_joined(column)))]
    artists = _names(segments[0]) if segments else ()
    return YtmTrack(
        youtube_id=_row_video_id(row),
        title=title,
        artists=artists or release.artists,
        album=release.title,
        duration_s=durations[0] if durations else None,
        thumbnail_url=release.thumbnail_url,
        artist_ids=_artist_ids(columns[1], artists) if artists else release.artist_ids,
    )


def _release(
    browse_id: str,
    node: dict[str, Any],
    title: str,
    segments: list[list[str]],
    artists: tuple[str, ...],
    artist_ids: tuple[str | None, ...],
) -> YtmRelease | None:
    if not ALBUM_ID_RE.fullmatch(browse_id) or not title:
        return None
    kind = _KINDS.get(segments[0][0].casefold(), "album") if segments else "album"
    return YtmRelease(
        browse_id=browse_id,
        playlist_id=_audio_playlist_id(node),
        title=title,
        artists=artists,
        kind=kind,
        year=_year(segments),
        thumbnail_url=_thumbnail(node.get("thumbnail") or node.get("thumbnailRenderer")),
        artist_ids=artist_ids,
    )


def _parse_album_row(row: dict[str, Any]) -> YtmRelease | None:
    """A row of the album search: title, then `Album • artists • year`."""
    columns = _columns(row)
    if len(columns) < 2:
        return None
    segments = _segments(columns[1])
    middle = segments[1:-1] if _year(segments[-1:]) is not None else segments[1:]
    artists = _names(middle[0]) if middle else ()
    artist_ids = _artist_ids(columns[1], artists)
    return _release(_browse_id(row), row, _joined(columns[0]), segments, artists, artist_ids)


def _parse_artist_row(row: dict[str, Any]) -> YtmArtistRef | None:
    channel_id = _browse_id(row).removeprefix("MPLA")
    columns = _columns(row)
    name = _joined(columns[0]) if columns else ""
    if not name or not CHANNEL_ID_RE.fullmatch(channel_id):
        return None
    return YtmArtistRef(channel_id=channel_id, name=name, thumbnail_url=_thumbnail(row.get("thumbnail")))


def _parse_radio_song(row: dict[str, Any]) -> YtmRadioSong | None:
    """An entry of a radio. The second line is `artists • album • year` for songs and `artists • views •
    likes` for music videos, so only what links to an album is one."""
    video_id = row.get("videoId")
    kind = next(_find(row.get("navigationEndpoint"), "musicVideoType"), None)
    title = _joined(row.get("title"))
    byline = row.get("longBylineText")
    segments = _segments(byline)
    if not isinstance(video_id, str) or not VIDEO_ID_RE.fullmatch(video_id) or "unplayableText" in row:
        return None
    if kind not in _RADIO_TYPES or not title or not segments:
        return None
    artists = _names(segments[0])
    if not artists:
        return None
    album = next(
        (run["text"].strip() for run in _runs(byline) if ALBUM_ID_RE.fullmatch(_browse_id(run))), None
    )
    track = YtmTrack(
        youtube_id=video_id,
        title=title,
        artists=artists,
        album=album,
        duration_s=_duration(_joined(row.get("lengthText"))),
        thumbnail_url=_thumbnail(row.get("thumbnail")),
        artist_ids=_artist_ids(byline, artists),
    )
    return YtmRadioSong(track=track, is_video=kind != _RADIO_SONG)


def _parsed[T](rows: Iterator[dict[str, Any]], parse: Callable[[dict[str, Any]], T | None]) -> tuple[T, ...]:
    return tuple(item for row in rows if (item := parse(row)) is not None)


class RequestThrottle:
    """Keeps all catalog requests of the server below YouTube's limits: a token bucket that
    allows short bursts, and a pause for everybody once YouTube blocked a request."""

    def __init__(self, clock: Callable[[], float], sleep: Callable[[float], None]) -> None:
        self._clock = clock
        self._sleep = sleep
        self._lock = threading.Lock()
        self._tokens = float(REQUEST_BURST)
        self._refilled_at = clock()
        self._blocked_until: float | None = None
        self._pause_s = 0.0

    def acquire(self, *, bulk: bool = False) -> None:
        """Wait for a free request; raises `ytmusic_rate_limited` during a pause."""
        needed = 1 + (BULK_RESERVE if bulk else 0)
        while True:
            with self._lock:
                now = self._clock()
                if self._blocked_until is not None and now < self._blocked_until:
                    left = round(self._blocked_until - now)
                    raise YtMusicError("ytmusic_rate_limited", f"YouTube Music is paused for {left} s")
                refill = (now - self._refilled_at) * REQUESTS_PER_S
                self._tokens = min(float(REQUEST_BURST), self._tokens + refill)
                self._refilled_at = now
                if self._tokens >= needed:
                    self._tokens -= 1
                    return
                wait_s = (needed - self._tokens) / REQUESTS_PER_S
            self._sleep(max(wait_s, 0.05))

    def blocked(self) -> None:
        """YouTube refused a request. Parallel requests that were refused as well count only once."""
        with self._lock:
            now = self._clock()
            if self._blocked_until is not None and now < self._blocked_until:
                return
            self._pause_s = min(self._pause_s * 2, MAX_BLOCK_PAUSE_S) if self._pause_s else BLOCK_PAUSE_S
            self._blocked_until = now + self._pause_s
            logger.warning("YouTube Music blocks requests, pausing for %d s", self._pause_s)

    def succeeded(self) -> None:
        """A request went through. Answers that arrive during a pause were sent before it."""
        with self._lock:
            if self._blocked_until is not None and self._clock() >= self._blocked_until:
                self._blocked_until = None
                self._pause_s = 0.0


class WebYtMusicClient:
    """Reads the public catalog without an account. Results are cached in memory for 10 minutes."""

    def __init__(
        self,
        *,
        fetch: HttpFetch = urllib_fetch,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._fetch = fetch
        self._clock = clock
        self._sleep = sleep
        self._lock = threading.Lock()
        self._cache: dict[tuple[str, str], tuple[float, Any]] = {}
        self._throttle = RequestThrottle(clock, sleep)

    def search(self, query: str) -> YtmSearchResult:
        with ThreadPoolExecutor(max_workers=3) as pool:
            songs = pool.submit(self.search_songs, query)
            albums = pool.submit(self.search_albums, query)
            artists = pool.submit(self._search, query, _ARTISTS_FILTER, _parse_artist_row)
            return YtmSearchResult(songs=songs.result(), albums=albums.result(), artists=artists.result())

    def search_songs(self, query: str) -> tuple[YtmTrack, ...]:
        return self._search(query, _SONGS_FILTER, _parse_song)

    def search_albums(self, query: str) -> tuple[YtmRelease, ...]:
        return self._search(query, _ALBUMS_FILTER, _parse_album_row)

    def album(self, browse_id: str) -> YtmAlbum:
        release = self._cached(("album", browse_id), lambda: self._fetch_release(browse_id))
        return YtmAlbum(release=release, tracks=self._release_tracks(release, bulk=False))

    def release_tracks(self, release: YtmRelease) -> tuple[YtmTrack, ...]:
        """The tracks in album order, for imports of many releases: searches and pages go first."""
        return self._release_tracks(release, bulk=True)

    def _release_tracks(self, release: YtmRelease, *, bulk: bool) -> tuple[YtmTrack, ...]:
        """They come from the album's playlist, not from the album page: the page links the music video of
        a song when there is one, the playlist always the album recording."""
        playlist_id = release.playlist_id
        if playlist_id is None:
            full = self._cached(
                ("album", release.browse_id), lambda: self._fetch_release(release.browse_id, bulk=bulk)
            )
            playlist_id = full.playlist_id
        if playlist_id is None:
            raise YtMusicError("ytmusic_not_found", f"Album {release.browse_id} has no playlist")
        rows = self._cached(
            ("playlist", playlist_id), lambda: self._fetch_playlist_rows(playlist_id, bulk=bulk)
        )
        tracks = [_parse_playlist_track(row, release) for row in rows]
        return tuple(track for track in tracks if track is not None)

    def artist(self, channel_id: str) -> YtmArtist:
        return self._cached(("artist", channel_id), lambda: self._fetch_artist(channel_id))

    def radio(self, video_id: str) -> YtmRadioPage:
        """Songs that fit a song, which is the first entry itself. Never cached: every request brings
        others."""
        return self._radio_page(
            {"videoId": video_id, "playlistId": f"RDAMVM{video_id}", "params": _RADIO_PARAMS}
        )

    def radio_page(self, position: tuple[str, str | None]) -> YtmRadioPage:
        token, visitor = position
        return self._radio_page({"continuation": token}, visitor)

    def _radio_page(self, body: dict[str, Any], visitor: str | None = None) -> YtmRadioPage:
        body = {**body, "enablePersistentPlaylistPanel": True, "isAudioOnly": True}
        payload = self._post("next", body, visitor)
        panel: Any = next(_find(payload.get("continuationContents"), "playlistPanelContinuation"), None)
        if panel is None:
            panel = next(_find(payload.get("contents"), "playlistPanelRenderer"), None)
        if not isinstance(panel, dict):
            raise YtMusicError("ytmusic_unavailable", "YouTube Music returned no radio")
        rows = (
            row for row in _find(panel.get("contents"), "playlistPanelVideoRenderer") if isinstance(row, dict)
        )
        songs = _parsed(rows, _parse_radio_song)
        token = next(
            (
                data.get("continuation")
                for data in _find(panel.get("continuations"), "nextRadioContinuationData")
                if isinstance(data, dict)
            ),
            None,
        )
        return YtmRadioPage(
            songs, (token, visitor or _visitor_data(payload)) if isinstance(token, str) else None
        )

    def _search(self, query: str, params: str, parse: Callable[[dict[str, Any]], T | None]) -> tuple[T, ...]:
        normalized = " ".join(query.split())

        def load() -> tuple[T, ...]:
            payload = self._post("search", {"query": normalized, "params": params})
            if "contents" not in payload:
                raise YtMusicError("ytmusic_unavailable", "YouTube Music search returned no contents")
            return _parsed(_rows(payload["contents"]), parse)

        return self._cached((params, normalized.casefold()), load)

    def _fetch_release(self, browse_id: str, *, bulk: bool = False) -> YtmRelease:
        payload = self._post("browse", {"browseId": browse_id}, bulk=bulk)
        header = next(_find(payload.get("contents"), "musicResponsiveHeaderRenderer"), None)
        if not isinstance(header, dict):
            raise YtMusicError("ytmusic_not_found", f"YouTube Music has no album {browse_id}")
        artist_text = header.get("straplineTextOne")
        artist_segments = _segments(artist_text)
        artists = _names(artist_segments[0]) if artist_segments else ()
        release = _release(
            browse_id,
            header,
            _joined(header.get("title")),
            _segments(header.get("subtitle")),
            artists,
            _artist_ids(artist_text, artists),
        )
        if release is None:
            raise YtMusicError("ytmusic_not_found", f"YouTube Music has no album {browse_id}")
        return release

    def _fetch_playlist_rows(self, playlist_id: str, *, bulk: bool) -> list[dict[str, Any]]:
        payload = self._post("browse", {"browseId": f"VL{playlist_id}"}, bulk=bulk)
        shelf = next(_find(payload.get("contents"), "musicPlaylistShelfRenderer"), None)
        if not isinstance(shelf, dict):
            raise YtMusicError("ytmusic_not_found", f"YouTube Music has no playlist {playlist_id}")
        visitor = _visitor_data(payload)
        items: Any = shelf.get("contents")
        rows = list(_rows(items))
        for _ in range(_MAX_PAGES):
            token = next((command.get("token") for command in _find(items, "continuationCommand")), None)
            if not isinstance(token, str):
                break
            page = self._post("browse", {"continuation": token}, visitor, bulk=bulk)
            items = list(_find(page.get("onResponseReceivedActions"), "continuationItems"))
            rows.extend(_rows(items))
        return rows

    def _fetch_artist(self, channel_id: str) -> YtmArtist:
        payload = self._post("browse", {"browseId": f"MPAD{channel_id}"})
        header = next(_find(payload.get("header"), "musicHeaderRenderer"), None)
        name = _joined(header.get("title")) if isinstance(header, dict) else ""
        grid: Any = next(_find(payload.get("contents"), "gridRenderer"), None)
        if not name or not isinstance(grid, dict):
            raise YtMusicError("ytmusic_not_found", f"YouTube Music has no releases for {channel_id}")
        visitor = _visitor_data(payload)
        releases: dict[str, YtmRelease] = {}
        token: Any = None
        for _ in range(_MAX_PAGES):
            for item in _find(grid.get("items"), "musicTwoRowItemRenderer"):
                release = _release(
                    _browse_id(item),
                    item,
                    _joined(item.get("title")),
                    _segments(item.get("subtitle")),
                    (name,),
                    (channel_id,),
                )
                if release is not None:
                    releases.setdefault(release.browse_id, release)
            token = next(
                (
                    data.get("continuation")
                    for data in _find(grid.get("continuations"), "nextContinuationData")
                ),
                None,
            )
            if not isinstance(token, str) or len(releases) >= MAX_RELEASES:
                break
            # Without the visitor id of the first page this answers "Something went wrong".
            page = self._post("browse", {"continuation": token}, visitor)
            grid = next(_find(page.get("continuationContents"), "gridContinuation"), {})
        kept = tuple(releases.values())[:MAX_RELEASES]
        truncated = len(releases) > MAX_RELEASES or isinstance(token, str)
        return YtmArtist(channel_id=channel_id, name=name, releases=kept, truncated=truncated)

    def _cached(self, key: tuple[str, str], load: Callable[[], T]) -> T:
        now = self._clock()
        with self._lock:
            entry = self._cache.get(key)
            if entry is not None and now - entry[0] < CACHE_TTL_S:
                return cast(T, entry[1])
        value = load()
        with self._lock:
            self._cache = {k: v for k, v in self._cache.items() if now - v[0] < CACHE_TTL_S}
            while len(self._cache) >= CACHE_MAX_ENTRIES:
                del self._cache[next(iter(self._cache))]
            self._cache[key] = (now, value)
        return value

    def _post(
        self, endpoint: str, body: dict[str, Any], visitor_data: str | None = None, *, bulk: bool = False
    ) -> dict[str, Any]:
        """One API call; network errors and 5xx are retried twice, a block by YouTube never. `hl` is fixed
        to English because the parser reads words like "Album" and "Single"; the region stays that of the
        server."""
        client = {
            "clientName": "WEB_REMIX",
            "clientVersion": time.strftime("1.%Y%m%d.01.00", time.gmtime()),
            "hl": "en",
        }
        headers = {
            "Content-Type": "application/json",
            "Origin": "https://music.youtube.com",
            "User-Agent": _USER_AGENT,
        }
        if visitor_data is not None:
            client["visitorData"] = visitor_data
            headers["X-Goog-Visitor-Id"] = visitor_data
        data = json.dumps({"context": {"client": client}, **body}).encode("utf-8")
        url = _API_URL.format(endpoint=endpoint)
        detail = ""
        for delay in (*_RETRY_DELAYS_S, None):
            self._throttle.acquire(bulk=bulk)
            try:
                status, response = self._fetch("POST", url, headers, data)
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                detail = f"YouTube Music request failed: {exc}"
            else:
                if _is_block(status, response):
                    self._throttle.blocked()
                    raise YtMusicError(
                        "ytmusic_rate_limited", f"YouTube Music blocks requests (HTTP {status})"
                    )
                if status == 200:
                    self._throttle.succeeded()
                    return _json_object(response)
                if status in (400, 404) and "browseId" in body:
                    raise YtMusicError("ytmusic_not_found", f"YouTube Music does not know {body['browseId']}")
                detail = f"YouTube Music returned HTTP {status}"
                if status < 500:
                    break
            if delay is not None:
                self._sleep(delay)
        raise YtMusicError("ytmusic_unavailable", detail)


def _is_block(status: int, body: bytes) -> bool:
    """HTTP 429, or Google's "unusual traffic" page (`/sorry/`), which may come with another status."""
    if status == 429:
        return True
    is_page = not body.lstrip().startswith(b"{")
    return is_page and (b"/sorry/" in body or b"unusual traffic" in body)


def _visitor_data(payload: dict[str, Any]) -> str | None:
    context = payload.get("responseContext")
    value = context.get("visitorData") if isinstance(context, dict) else None
    return value if isinstance(value, str) else None


def _json_object(body: bytes) -> dict[str, Any]:
    try:
        payload = json.loads(body)
    except ValueError as exc:
        raise YtMusicError("ytmusic_unavailable", "YouTube Music returned invalid JSON") from exc
    if not isinstance(payload, dict):
        raise YtMusicError("ytmusic_unavailable", "YouTube Music returned no JSON object")
    return payload
