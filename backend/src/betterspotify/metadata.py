"""Derive title, artist, album and year from a yt-dlp info dict."""

import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from betterspotify.fuzzy import normalize_name

SEPARATORS = (" - ", " – ", " — ")  # noqa: RUF001
NOISE_WORDS = frozenset(
    {
        "official video",
        "official music video",
        "official audio",
        "official lyric video",
        "official lyrics video",
        "lyric video",
        "lyrics video",
        "lyrics",
        "lyric",
        "audio",
        "visualizer",
        "official visualizer",
        "music video",
        "video",
        "hd",
        "hq",
        "4k",
        "official",
    }
)
_BRACKET_RE = re.compile(r"\(([^()]*)\)|\[[^[\]]*\]")
_GUESTS_RE = re.compile(
    r"^(?P<main>.*?\S)\s*(?P<open>[(\[])?\s*\b(?:feat|ft|featuring)\b(?:\.\s*|\s+)(?P<guests>[^\s&,;+/].*)$",
    re.IGNORECASE,
)
_TOPIC_SUFFIX = " - Topic"
_VEVO_SUFFIX = "VEVO"


@dataclass(frozen=True)
class TrackMetadata:
    title: str
    artist: str
    album: str | None
    year: int | None


def _collapse(value: str) -> str:
    return " ".join(value.split())


def clean_title(title: str) -> str:
    def keep_or_drop(match: re.Match[str]) -> str:
        content = match.group(1) if match.group(1) is not None else match.group(0)[1:-1]
        return "" if content.strip().lower() in NOISE_WORDS else match.group(0)

    return _collapse(_BRACKET_RE.sub(keep_or_drop, title))


def clean_channel(channel: str) -> str:
    name = channel.strip()
    if name.endswith(_TOPIC_SUFFIX):
        name = name[: -len(_TOPIC_SUFFIX)]
    if name.upper().endswith(_VEVO_SUFFIX):
        name = name[: -len(_VEVO_SUFFIX)]
    name = _collapse(name)
    return name or channel.strip()


def split_guests(name: str) -> tuple[str, str | None]:
    """`A feat. B` and `A (ft. B)` are the artist A with the guest B; None without a guest."""
    match = _GUESTS_RE.match(_collapse(name))
    if match is None:
        return name, None
    main, guests = match["main"].rstrip(" ,;-"), match["guests"]
    if match["open"]:
        if guests[-1] not in ")]":
            return name, None
        guests = guests[:-1].rstrip()
    if not normalize_name(main) or not normalize_name(guests):
        return name, None
    return main, guests


def title_with_guests(title: str, artist: str) -> str:
    """The title of a song by `artist`, with the guests: the library keeps only the main artist."""
    guests = split_guests(artist)[1]
    if guests is None or set(normalize_name(guests).split()) <= set(normalize_name(title).split()):
        return title
    return f"{title} (feat. {guests})"


def _split_title(title: str) -> tuple[str, str] | None:
    found: tuple[int, str] | None = None
    for separator in SEPARATORS:
        index = title.find(separator)
        if index != -1 and (found is None or index < found[0]):
            found = (index, separator)
    if found is None:
        return None
    index, separator = found
    left = title[:index].strip()
    right = title[index + len(separator) :].strip()
    return (left, right) if left and right else None


def _extract_title(info: Mapping[str, Any]) -> str:
    track = info.get("track")
    if isinstance(track, str):
        cleaned = clean_title(track)
        if cleaned:
            return cleaned
    raw_title = info.get("title")
    if isinstance(raw_title, str):
        split = _split_title(raw_title)
        if split is not None:
            right = clean_title(split[1])
            if right:
                return right
        whole = clean_title(raw_title)
        if whole:
            return whole
    return "Unknown title"


def _extract_artist(info: Mapping[str, Any]) -> str:
    artists = info.get("artists")
    if isinstance(artists, (list, tuple)) and artists and isinstance(artists[0], str):
        first = _collapse(artists[0])
        if first:
            return first
    artist = info.get("artist")
    if isinstance(artist, str):
        first = _collapse(artist.split(", ", 1)[0])
        if first:
            return first
    raw_title = info.get("title")
    if isinstance(raw_title, str):
        split = _split_title(raw_title)
        if split is not None:
            left = _collapse(split[0])
            if left:
                return left
    channel = info.get("channel")
    if channel is None:
        channel = info.get("uploader")
    if isinstance(channel, str):
        cleaned = clean_channel(channel)
        if cleaned:
            return cleaned
    return "Unknown artist"


def _extract_album(info: Mapping[str, Any]) -> str | None:
    album = info.get("album")
    if isinstance(album, str):
        return _collapse(album) or None
    return None


def _extract_year(info: Mapping[str, Any]) -> int | None:
    year = info.get("release_year")
    if isinstance(year, int) and 1900 <= year <= 2100:
        return year
    return None


def extract_metadata(info: Mapping[str, Any]) -> TrackMetadata:
    artist = _extract_artist(info)
    return TrackMetadata(
        title=title_with_guests(_extract_title(info), artist),
        artist=split_guests(artist)[0],
        album=_extract_album(info),
        year=_extract_year(info),
    )
