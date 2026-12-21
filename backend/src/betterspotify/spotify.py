"""Spotify playlist links and CSV exports (SPEC §3.6). Pure functions, no network."""

import csv
import io
import re
from dataclasses import dataclass
from urllib.parse import urlsplit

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


@dataclass(frozen=True)
class SpotifyPlaylist:
    playlist_id: str | None
    name: str
    cover_url: str | None
    tracks: tuple[SpotifyTrack, ...]
    truncated: bool


class SpotifyError(Exception):
    """A CSV export could not be read: `code` is an appendix C code, `detail` the message."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail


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
