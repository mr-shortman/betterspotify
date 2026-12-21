"""Spotify playlist links, CSV exports and the public web-player client (SPEC §3.6)."""

import csv
import io
import json
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol
from urllib.parse import urlsplit

from betterspotify.config import Settings
from betterspotify.youtube_url import UrlError

SPOTIFY_TRACK_LIMIT = 500
PLAYLIST_ID_RE = re.compile(r"^[A-Za-z0-9]{22}$")
_TRACK_ID_RE = re.compile(r"^[A-Za-z0-9]{22}$")
_INTL_SEGMENT_RE = re.compile(r"intl-[a-z]{2}(-[a-z]{2})?", re.IGNORECASE)
_YEAR_RE = re.compile(r"^[0-9]{4}")

# Header aliases per field, in priority order; matched case-insensitively after stripping.
_CSV_HEADER_ALIASES: dict[str, tuple[str, ...]] = {
    "title": ("Track Name", "Track name", "Title", "Name", "Song"),
    "artists": ("Artist Name(s)", "Artist Name", "Artist name", "Artists", "Artist"),
    "album": ("Album Name", "Album", "Album name"),
    "duration_ms": ("Duration (ms)", "Track Duration (ms)", "Duration_ms"),
    "release_date": ("Release Date", "Album Release Date"),
    "spotify_id": ("Track URI", "Spotify - id", "Spotify ID", "Track ID", "URI"),
}


@dataclass(frozen=True)
class SpotifyTrack:
    spotify_id: str | None
    title: str
    artists: tuple[str, ...]
    album: str | None
    year: int | None
    duration_ms: int | None
    added_at: str | None = None


@dataclass(frozen=True)
class SpotifyPlaylist:
    playlist_id: str | None
    name: str
    cover_url: str | None
    tracks: tuple[SpotifyTrack, ...]
    truncated: bool


class SpotifyError(Exception):
    """A Spotify playlist could not be read: `code` is an appendix C code, `detail` the message."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail


HttpFetch = Callable[[str, str, dict[str, str], bytes | None], tuple[int, bytes]]

_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"
_EMBED_URL = "https://open.spotify.com/embed/playlist/{playlist_id}"
_QUERY_URL = "https://api-partner.spotify.com/pathfinder/v2/query"
_NEXT_DATA_RE = re.compile(r'<script[^>]*id="__NEXT_DATA__"[^>]*>(.*?)</script>', re.S)
_TOKEN_MARGIN_MS = 60_000


def urllib_fetch(method: str, url: str, headers: dict[str, str], body: bytes | None) -> tuple[int, bytes]:
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()


class SpotifyClient(Protocol):
    def fetch_playlist(self, playlist_id: str) -> SpotifyPlaylist: ...


class WebPlayerSpotifyClient:
    """Reads public playlists through the anonymous web-player token and GraphQL endpoint."""

    def __init__(
        self,
        settings: Settings,
        *,
        fetch: HttpFetch = urllib_fetch,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._settings = settings
        self._fetch = fetch
        self._clock = clock
        self._lock = threading.Lock()
        self._token: str | None = None
        self._expires_ms = 0

    def fetch_playlist(self, playlist_id: str) -> SpotifyPlaylist:
        body = json.dumps(
            {
                "variables": {
                    "uri": f"spotify:playlist:{playlist_id}",
                    "offset": 0,
                    "limit": SPOTIFY_TRACK_LIMIT,
                },
                "operationName": "fetchPlaylist",
                "extensions": {
                    "persistedQuery": {
                        "version": 1,
                        "sha256Hash": self._settings.spotify_playlist_query_hash,
                    }
                },
            }
        ).encode("utf-8")
        token = self._get_token(playlist_id)
        for attempt in range(2):
            headers = {
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
                "User-Agent": _USER_AGENT,
            }
            try:
                status, response_body = self._fetch("POST", _QUERY_URL, headers, body)
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                raise SpotifyError("spotify_unavailable", f"Spotify request failed: {exc}") from exc
            if status == 401:
                if attempt == 1:
                    raise SpotifyError("spotify_unavailable", "Spotify rejected the access token")
                token = self._get_token(playlist_id, renew=True)
                continue
            if status == 412:
                raise SpotifyError(
                    "spotify_unavailable",
                    "Spotify rejected the query hash; update SPOTIFY_PLAYLIST_QUERY_HASH",
                )
            if status != 200:
                text = response_body.decode("utf-8", errors="replace").strip()
                detail = f"Spotify returned HTTP {status}"
                if text:
                    detail = f"{detail}: {text[:200]}"
                raise SpotifyError("spotify_unavailable", detail)
            return self._parse_playlist(playlist_id, response_body)
        raise SpotifyError("spotify_unavailable", "Spotify request failed")

    def _get_token(self, playlist_id: str, *, renew: bool = False) -> str:
        with self._lock:
            if renew:
                self._token = None
                self._expires_ms = 0
            if self._token is not None and self._clock() * 1000 < self._expires_ms - _TOKEN_MARGIN_MS:
                return self._token
            token, expires_ms = self._fetch_token(playlist_id)
            self._token = token
            self._expires_ms = expires_ms
            return token

    def _fetch_token(self, playlist_id: str) -> tuple[str, int]:
        url = _EMBED_URL.format(playlist_id=playlist_id)
        try:
            status, body = self._fetch("GET", url, {"User-Agent": _USER_AGENT}, None)
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise SpotifyError("spotify_unavailable", f"Spotify request failed: {exc}") from exc
        if status == 404:
            raise SpotifyError("spotify_playlist_not_found", "Spotify playlist not found")
        if status != 200:
            raise SpotifyError("spotify_unavailable", f"Spotify embed page returned HTTP {status}")
        text = body.decode("utf-8", errors="replace")
        match = _NEXT_DATA_RE.search(text)
        if match is None:
            raise SpotifyError("spotify_unavailable", "Spotify embed page has no __NEXT_DATA__")
        try:
            payload = json.loads(match.group(1))
            session = payload["props"]["pageProps"]["state"]["settings"]["session"]
            token = session["accessToken"]
            expires_ms = session["accessTokenExpirationTimestampMs"]
        except (ValueError, KeyError, TypeError) as exc:
            raise SpotifyError("spotify_unavailable", "Spotify embed page has an invalid token") from exc
        if (
            not isinstance(token, str)
            or not token
            or not isinstance(expires_ms, int)
            or isinstance(expires_ms, bool)
        ):
            raise SpotifyError("spotify_unavailable", "Spotify embed page has an invalid token")
        return token, expires_ms

    def _parse_playlist(self, playlist_id: str, body: bytes) -> SpotifyPlaylist:
        try:
            payload = json.loads(body)
        except ValueError as exc:
            raise SpotifyError("spotify_unavailable", "Spotify returned invalid JSON") from exc
        data = payload.get("data") if isinstance(payload, dict) else None
        playlist = data.get("playlistV2") if isinstance(data, dict) else None
        if not isinstance(playlist, dict):
            raise SpotifyError("spotify_unavailable", "Spotify response has no playlist")
        typename = playlist.get("__typename")
        if typename == "NotFound":
            raise SpotifyError("spotify_playlist_not_found", "Spotify playlist not found")
        if typename != "Playlist":
            raise SpotifyError("spotify_unavailable", f"Unexpected Spotify playlist type: {typename}")

        raw_name = playlist.get("name")
        name = raw_name.strip()[:100] if isinstance(raw_name, str) else ""
        content = playlist.get("content")
        content = content if isinstance(content, dict) else {}
        total = content.get("totalCount")
        truncated = isinstance(total, int) and not isinstance(total, bool) and total > SPOTIFY_TRACK_LIMIT
        items = content.get("items")
        items = items if isinstance(items, list) else []

        tracks: list[SpotifyTrack] = []
        for item in items:
            if len(tracks) >= SPOTIFY_TRACK_LIMIT:
                break
            track = _parse_web_track(item)
            if track is not None:
                tracks.append(track)
        if not tracks:
            raise SpotifyError("empty_playlist", "The Spotify playlist has no usable tracks")
        return SpotifyPlaylist(
            playlist_id=playlist_id,
            name=name or "Spotify playlist",
            cover_url=_playlist_cover_url(playlist),
            tracks=tuple(tracks),
            truncated=truncated,
        )


def _playlist_cover_url(playlist: dict[str, Any]) -> str | None:
    images = playlist.get("images")
    items = images.get("items") if isinstance(images, dict) else None
    first = items[0] if isinstance(items, list) and items and isinstance(items[0], dict) else None
    sources = first.get("sources") if isinstance(first, dict) else None
    if not isinstance(sources, list):
        return None
    best_url: str | None = None
    best_width = -1
    for source in sources:
        if not isinstance(source, dict):
            continue
        url = source.get("url")
        if not isinstance(url, str) or not url:
            continue
        raw_width = source.get("width")
        width = raw_width if isinstance(raw_width, int) and not isinstance(raw_width, bool) else 0
        if width > best_width:
            best_width = width
            best_url = url
    return best_url


def _parse_web_track(item: Any) -> SpotifyTrack | None:
    if not isinstance(item, dict):
        return None
    wrapper = item.get("itemV2")
    if not isinstance(wrapper, dict) or wrapper.get("__typename") != "TrackResponseWrapper":
        return None
    data = wrapper.get("data")
    if not isinstance(data, dict) or data.get("__typename") != "Track":
        return None
    raw_title = data.get("name")
    if not isinstance(raw_title, str) or not raw_title.strip():
        return None
    artists_obj = data.get("artists")
    artist_items = artists_obj.get("items") if isinstance(artists_obj, dict) else None
    artists: list[str] = []
    if isinstance(artist_items, list):
        for artist in artist_items:
            profile = artist.get("profile") if isinstance(artist, dict) else None
            artist_name = profile.get("name") if isinstance(profile, dict) else None
            if isinstance(artist_name, str) and artist_name.strip():
                artists.append(artist_name.strip())
    if not artists:
        return None
    uri = data.get("uri")
    spotify_id = uri.rsplit(":", 1)[-1] if isinstance(uri, str) and uri else None
    if not spotify_id:
        spotify_id = None
    album_obj = data.get("albumOfTrack")
    album_name = album_obj.get("name") if isinstance(album_obj, dict) else None
    album = album_name.strip() or None if isinstance(album_name, str) else None
    duration_obj = data.get("trackDuration")
    raw_duration = duration_obj.get("totalMilliseconds") if isinstance(duration_obj, dict) else None
    duration_ms = (
        raw_duration
        if isinstance(raw_duration, int) and not isinstance(raw_duration, bool) and raw_duration > 0
        else None
    )
    added_obj = item.get("addedAt")
    raw_added = added_obj.get("isoString") if isinstance(added_obj, dict) else None
    added_at = raw_added.strip() if isinstance(raw_added, str) and raw_added.strip() else None
    return SpotifyTrack(
        spotify_id=spotify_id,
        title=raw_title.strip(),
        artists=tuple(artists),
        album=album,
        year=None,
        duration_ms=duration_ms,
        added_at=added_at,
    )


def parse_spotify_playlist_url(text: str) -> str:
    """Return the 22-character playlist id, or raise `UrlError` (`invalid_url` / `unsupported_url`)."""
    stripped = text.strip()
    if not stripped or any(ch.isspace() for ch in stripped):
        raise UrlError("invalid_url", "Not a valid URL")

    if stripped.lower().startswith("spotify:"):
        parts = stripped.split(":")
        if (
            len(parts) == 3
            and parts[0].lower() == "spotify"
            and parts[1].lower() == "playlist"
            and PLAYLIST_ID_RE.fullmatch(parts[2])
        ):
            return parts[2]
        raise UrlError("unsupported_url", "Only Spotify playlists are supported")

    candidate = stripped if "://" in stripped else "https://" + stripped
    try:
        parsed = urlsplit(candidate)
        host = (parsed.hostname or "").lower()
    except ValueError as exc:
        raise UrlError("invalid_url", "Not a valid URL") from exc
    host = host.removeprefix("www.")
    if not host or "." not in host:
        raise UrlError("invalid_url", "Not a valid URL")
    if host != "open.spotify.com":
        raise UrlError("unsupported_url", "Only open.spotify.com playlists are supported")

    segments = [segment for segment in parsed.path.split("/") if segment]
    if segments and _INTL_SEGMENT_RE.fullmatch(segments[0]):
        segments = segments[1:]
    if segments and segments[0] == "embed":
        segments = segments[1:]
    if len(segments) == 2 and segments[0] == "playlist" and PLAYLIST_ID_RE.fullmatch(segments[1]):
        return segments[1]
    raise UrlError("unsupported_url", "Only open.spotify.com playlists are supported")


def canonical_playlist_url(playlist_id: str) -> str:
    return f"https://open.spotify.com/playlist/{playlist_id}"


def _header_columns(fieldnames: list[str]) -> dict[str, str]:
    """Map each field to the first matching header name (case-insensitive, stripped)."""
    by_lowered = {name.strip().lower(): name for name in fieldnames if name is not None}
    columns: dict[str, str] = {}
    for field, aliases in _CSV_HEADER_ALIASES.items():
        for alias in aliases:
            header = by_lowered.get(alias.lower())
            if header is not None:
                columns[field] = header
                break
    return columns


def _parse_spotify_track_id(cell: str) -> str | None:
    value = cell.strip()
    if not value:
        return None
    if value.startswith("spotify:track:"):
        candidate = value[len("spotify:track:") :]
        return candidate if _TRACK_ID_RE.fullmatch(candidate) else None
    if _TRACK_ID_RE.fullmatch(value):
        return value
    candidate = value if "://" in value else "https://" + value
    try:
        parsed = urlsplit(candidate)
    except ValueError:
        return None
    host = (parsed.hostname or "").lower().removeprefix("www.")
    if host != "open.spotify.com":
        return None
    segments = [segment for segment in parsed.path.split("/") if segment]
    if len(segments) == 2 and segments[0] == "track" and _TRACK_ID_RE.fullmatch(segments[1]):
        return segments[1]
    return None


def _cell(row: dict[str, str | list[str] | None], header: str | None) -> str:
    if header is None:
        return ""
    value = row.get(header)
    if value is None or isinstance(value, list):
        return ""
    return value


def parse_spotify_csv(data: bytes, name: str) -> SpotifyPlaylist:
    """Parse an uploaded CSV export; raise `SpotifyError` with `invalid_csv` or `empty_playlist`."""
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise SpotifyError("invalid_csv", "The file is not UTF-8 text") from exc

    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise SpotifyError("invalid_csv", "The CSV has no header row")
    columns = _header_columns(list(reader.fieldnames))
    if "title" not in columns or "artists" not in columns:
        raise SpotifyError("invalid_csv", "The CSV has no title and artist columns")

    tracks: list[SpotifyTrack] = []
    usable_rows = 0
    truncated = False
    for row in reader:
        title = _cell(row, columns["title"]).strip()
        if not title:
            continue
        artists = tuple(
            part.strip() for part in re.split(r"[,;]", _cell(row, columns["artists"])) if part.strip()
        )
        if not artists:
            continue

        usable_rows += 1
        if len(tracks) >= SPOTIFY_TRACK_LIMIT:
            truncated = True
            continue

        album = _cell(row, columns.get("album")).strip()
        duration_ms: int | None = None
        raw_duration = _cell(row, columns.get("duration_ms")).strip()
        if raw_duration:
            try:
                value = int(float(raw_duration))
            except (ValueError, OverflowError):
                value = 0
            if value > 0:
                duration_ms = value
        year: int | None = None
        year_match = _YEAR_RE.match(_cell(row, columns.get("release_date")).strip())
        if year_match:
            year = int(year_match.group())

        tracks.append(
            SpotifyTrack(
                spotify_id=_parse_spotify_track_id(_cell(row, columns.get("spotify_id"))),
                title=title,
                artists=artists,
                album=album or None,
                year=year,
                duration_ms=duration_ms,
            )
        )

    if usable_rows == 0:
        raise SpotifyError("empty_playlist", "The CSV has no usable tracks")

    playlist_name = name.strip()[:100] or "Spotify playlist"
    return SpotifyPlaylist(
        playlist_id=None,
        name=playlist_name,
        cover_url=None,
        tracks=tuple(tracks),
        truncated=truncated,
    )
