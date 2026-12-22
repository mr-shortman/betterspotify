"""Match Spotify tracks to YouTube search results: pure text scoring helpers."""

import difflib
import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass

from betterspotify.downloader import VideoInfo
from betterspotify.metadata import clean_channel, clean_title, extract_metadata

SEARCH_RESULTS = 8
AUTO_SELECT_SCORE = 60
GOOD_SCORE = 80
KNOWN_SCORE = 100

VERSION_SUFFIX = re.compile(
    r"(?:\d{4}\s+)?(?:digital\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+version)?"
    r"|mono(?:\s+version)?"
    r"|stereo(?:\s+version)?",
    re.IGNORECASE,
)
_VERSION_SUFFIX_TAIL = re.compile(
    r"\s+-\s+(?:" + VERSION_SUFFIX.pattern + r")\s*$",
    re.IGNORECASE,
)
_BRACKET_GROUP = re.compile(r"\(([^()]*)\)|\[([^\[\]]*)\]")
_FEATURING_GROUP = re.compile(
    r"[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s[^\)\]]*[\)\]]",
    re.IGNORECASE,
)
_FEATURING_TAIL = re.compile(
    r"\s+(?:feat\.?|ft\.?|featuring)\s.*$",
    re.IGNORECASE,
)

VERSION_WORDS = (
    "live",
    "cover",
    "karaoke",
    "instrumental",
    "remix",
    "sped up",
    "slowed",
    "reverb",
    "nightcore",
    "8d",
    "acoustic",
    "piano",
    "tutorial",
    "reaction",
    "lesson",
    "mashup",
    "extended",
    "1 hour",
    "10 hours",
    "loop",
)


@dataclass(frozen=True)
class ScoreBreakdown:
    title: int
    artist: int
    duration: int
    channel: int
    penalty: int
    penalty_words: tuple[str, ...]

    @property
    def total(self) -> int:
        return max(0, min(100, self.title + self.artist + self.duration + self.channel - self.penalty))


def _collapse(value: str) -> str:
    return " ".join(value.split())


def normalize_text(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    without_combining = "".join(char for char in decomposed if not unicodedata.combining(char))
    folded = without_combining.casefold().replace("&", " and ")
    cleaned = "".join(char if char.isalnum() else " " for char in folded)
    return _collapse(cleaned)


def strip_version_suffix(title: str) -> str:
    result = title
    while True:
        updated = _VERSION_SUFFIX_TAIL.sub("", result)
        if updated == result:
            break
        result = updated

    def drop_version_group(match: re.Match[str]) -> str:
        inner = match.group(1) if match.group(1) is not None else match.group(2)
        return "" if VERSION_SUFFIX.fullmatch(inner.strip()) else match.group(0)

    result = _BRACKET_GROUP.sub(drop_version_group, result)
    return _collapse(result)


def strip_featuring(title: str) -> str:
    result = _FEATURING_GROUP.sub("", title)
    result = _FEATURING_TAIL.sub("", result)
    return _collapse(result)


def comparable_title(title: str) -> str:
    return normalize_text(strip_featuring(strip_version_suffix(clean_title(title))))


def similarity(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    score = difflib.SequenceMatcher(None, a, b).ratio()
    if f" {a} " in f" {b} " or f" {b} " in f" {a} ":
        score = max(score, 0.9)
    return score


def _same_name(a: str, b: str) -> bool:
    """Normalized names that are equal, also when one is written in more words (`AnnenMayKantereit`)."""
    return a.replace(" ", "") == b.replace(" ", "")


def default_query(title: str, artists: Sequence[str]) -> str:
    stripped = strip_featuring(strip_version_suffix(title))
    if artists:
        return f"{artists[0]} - {stripped}"
    return stripped


def _duration_score(duration_ms: int | None, candidate_duration_s: int | None) -> int:
    if duration_ms is None or candidate_duration_s is None:
        return 8
    difference = abs(duration_ms / 1000 - candidate_duration_s)
    if difference <= 3:
        return 20
    if difference >= 20:
        return 0
    return round(20 * (20 - difference) / 17)


def score_candidate(
    title: str,
    artists: Sequence[str],
    album: str | None,
    duration_ms: int | None,
    candidate: VideoInfo,
) -> ScoreBreakdown:
    meta = extract_metadata(candidate.raw)
    names = [name for artist in artists if (name := normalize_text(artist))]
    channel_n = normalize_text(clean_channel(candidate.channel))
    raw_n = normalize_text(candidate.title)

    title_score = round(45 * similarity(comparable_title(title), comparable_title(meta.title)))

    artist_ratio = max((similarity(name, normalize_text(meta.artist)) for name in names), default=0.0)
    if any(name == channel_n for name in names):
        artist_ratio = 1.0
    elif any(f" {name} " in f" {raw_n} " for name in names):
        artist_ratio = max(artist_ratio, 0.9)
    artist_score = round(25 * artist_ratio)

    duration_score = _duration_score(duration_ms, candidate.duration_s)

    # Every song of YouTube Music comes from a "… - Topic" channel, so the channel only says something when it
    # is the one of the artist.
    if not any(_same_name(name, channel_n) for name in names):
        channel_score = 0
    elif candidate.channel.strip().endswith(" - Topic"):
        channel_score = 10
    else:
        channel_score = 8

    reference = normalize_text(title + " " + (album or ""))
    hits = tuple(
        word for word in VERSION_WORDS if f" {word} " in f" {raw_n} " and f" {word} " not in f" {reference} "
    )
    penalty = 25 * len(hits)

    return ScoreBreakdown(
        title=title_score,
        artist=artist_score,
        duration=duration_score,
        channel=channel_score,
        penalty=penalty,
        penalty_words=hits,
    )
