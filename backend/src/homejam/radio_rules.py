"""Which songs a radio plays and when it loads them: pure rules without network, database and player."""

import re
from collections import Counter
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Literal

from pydantic import BaseModel

from homejam.matching import comparable_title, normalize_text

# Songs of one round; the next round is asked for when only a few are left.
SIZE = 25
PER_ARTIST = 2
# The artist the radio began with; the first song itself is not counted.
PER_SEED_ARTIST = 3
# So many songs are ready or loading after the current one.
AHEAD = 3
# So many songs skipped one after the other: the radio is on the wrong track.
SKIPS = 3
# How much the first places count compared with being suggested by several sources.
RANK_BASE = 30
# How far the songs at the front move when the user likes or skips something alike.
PLACE_BASE = 10
# What is liked less than this suggests nothing more: skipped twice and never heard.
DISLIKED = 0.6
# Recordings of one song are about the same length.
SAME_LENGTH_S = 8

_BRACKETS = re.compile(r"\s*(?:\([^()]*\)|\[[^\[\]]*\])")


class RadioEntry(BaseModel):
    youtube_id: str
    title: str
    artists: list[str]
    album: str | None = None
    duration_s: int | None = None
    thumbnail_url: str | None = None
    is_video: bool = False
    # Already in the library of the user when it was suggested.
    known: bool = False
    # `waiting` with a track is there already, without one it has to be loaded.
    state: Literal["waiting", "loading", "ready", "failed"] = "waiting"
    track_id: int | None = None
    # It has been handed to the player.
    queued: bool = False
    result: Literal["heard", "skipped"] | None = None
    # The videos whose radios suggested it.
    sources: list[str] = []
    # Where it stood when it was found, before the opinions of the user moved it.
    place: int = 0
    # Still in the queue, until songs that fit better are there.
    stale: bool = False


class Opinions:
    """What the user thinks of the songs so far, for each artist and each source."""

    def __init__(self, entries: Sequence[RadioEntry]) -> None:
        self._heard: Counter[tuple[str, str]] = Counter()
        self._skipped: Counter[tuple[str, str]] = Counter()
        for entry in entries:
            if entry.result is not None:
                counter = self._heard if entry.result == "heard" else self._skipped
                counter.update({("artist", artist_key(entry)), *(("source", id_) for id_ in entry.sources)})

    def _liking(self, kind: str, key: str) -> float:
        """Between 0 and 2, and 1 when nothing is known."""
        heard, skipped = self._heard[kind, key], self._skipped[kind, key]
        return 2 * (heard + 1) / (heard + skipped + 2)

    def of_source(self, source: str) -> float:
        return self._liking("source", source)

    def of(self, entry: RadioEntry) -> float:
        sources = [self.of_source(source) for source in entry.sources]
        return self._liking("artist", artist_key(entry)) * (sum(sources) / len(sources) if sources else 1)


def fuse(ranks: Mapping[str, Mapping[str, int]], weights: Mapping[str, float]) -> list[str]:
    """One list out of those of several sources, given as the rank of each video per source. What several
    suggest comes first."""
    scores: dict[str, float] = {}
    for source, videos in ranks.items():
        for video, rank in videos.items():
            scores[video] = scores.get(video, 0) + weights[source] / (RANK_BASE + rank)
    return sorted(scores, key=lambda video: -scores[video])


def sort_waiting(entries: Sequence[RadioEntry]) -> list[RadioEntry]:
    """What the user liked brings songs of the same artist and source forward, what was skipped moves them
    back. Only songs that wait change their places."""
    opinions = Opinions(entries)
    waiting = [entry for entry in entries if entry.state == "waiting" and not entry.queued]
    first = min((entry.place for entry in waiting), default=0)
    order = iter(sorted(waiting, key=lambda entry: (entry.place - first + PLACE_BASE) / opinions.of(entry)))
    return [next(order) if entry.state == "waiting" and not entry.queued else entry for entry in entries]


@lru_cache(maxsize=4096)
def _title(title: str) -> str:
    return comparable_title(title) or title.strip().casefold()


@lru_cache(maxsize=4096)
def _bare_title(title: str) -> str:
    """Without `(Radio Edit)`, `[From …]` and the like."""
    return _title(_BRACKETS.sub("", title)) if _BRACKETS.sub("", title).strip() else _title(title)


def artist_key(entry: RadioEntry) -> str:
    return normalize_text(entry.artists[0]) or entry.artists[0].strip().casefold()


def is_same_song(a: RadioEntry, b: RadioEntry) -> bool:
    """The same recording, another version or a cover. By its title alone a cover cannot be told from another
    song with the same name, and a radio does well without either."""
    if a.youtube_id == b.youtube_id or _title(a.title) == _title(b.title):
        return True
    if _bare_title(a.title) != _bare_title(b.title):
        return False
    if artist_key(a) == artist_key(b):
        return True
    return (
        a.duration_s is not None
        and b.duration_s is not None
        and abs(a.duration_s - b.duration_s) <= SAME_LENGTH_S
    )


def select(
    seed: RadioEntry,
    candidates: Sequence[RadioEntry],
    used: Sequence[RadioEntry] = (),
    recent: Collection[str] = (),
    *,
    size: int = SIZE,
    mostly_new: bool = True,
) -> list[RadioEntry]:
    """The next round of a radio, in the order of the candidates. `used` are the songs of earlier rounds,
    `recent` the videos the user heard or skipped in a radio lately. With `mostly_new` at least half of them
    are new to the user."""
    most_known = size // 2 if mostly_new else size
    while True:
        chosen = _select(seed, candidates, used, recent, size, most_known)
        new = sum(not entry.known for entry in chosen)
        if not mostly_new or len(chosen) - new <= new:
            return chosen
        most_known = new


def _select(
    seed: RadioEntry,
    candidates: Sequence[RadioEntry],
    used: Sequence[RadioEntry],
    recent: Collection[str],
    size: int,
    most_known: int,
) -> list[RadioEntry]:
    left = [entry for entry in candidates if entry.youtube_id not in recent]
    heard = [seed, *used]
    chosen: list[RadioEntry] = []
    per_artist: Counter[str] = Counter()
    known = 0

    while len(chosen) < size:
        last = artist_key((chosen or heard)[-1])
        for entry in left:
            artist = artist_key(entry)
            most = PER_SEED_ARTIST if artist == artist_key(seed) else PER_ARTIST
            if artist == last or per_artist[artist] >= most or (entry.known and known >= most_known):
                continue
            if not any(is_same_song(entry, other) for other in (*heard, *chosen)):
                break
        else:
            return chosen
        left.remove(entry)
        chosen.append(entry)
        per_artist[artist] += 1
        known += entry.known
    return chosen


@dataclass
class Step:
    """What a radio does now: songs for the end of the queue, and songs to load."""

    append: list[RadioEntry] = field(default_factory=list)
    load: list[RadioEntry] = field(default_factory=list)


def plan(entries: Sequence[RadioEntry], upcoming: int, last_artist: str | None, can_load: bool) -> Step:
    """`upcoming` songs come after the current one. Songs that are there fill the time until the others are
    loaded, so they may overtake them; and at least one always follows the current song."""
    step = Step()
    last = last_artist

    def following() -> int:
        return upcoming + len(step.append)

    def append(entry: RadioEntry) -> None:
        nonlocal last
        step.append.append(entry)
        last = artist_key(entry)

    ready = [entry for entry in entries if entry.state == "ready" and not entry.queued]
    while ready:
        # Not the same artist twice in a row, as long as there is something else to play.
        entry = next((entry for entry in ready if artist_key(entry) != last), ready[0])
        if artist_key(entry) == last and following() > 0:
            break
        append(entry)
        ready.remove(entry)

    waiting = [entry for entry in entries if entry.state == "waiting" and not entry.queued]
    loading = sum(entry.state == "loading" for entry in entries)
    missing = AHEAD - following() - len(ready) - loading
    for entry in waiting:
        if missing <= 0:
            break
        if entry.track_id is None:
            if not can_load:
                continue
            step.load.append(entry)
        elif artist_key(entry) == last:
            continue
        else:
            append(entry)
        missing -= 1

    if following() == 0:
        there = [entry for entry in waiting if entry.track_id is not None]
        spare = next((entry for entry in there if artist_key(entry) != last), next(iter(there), None))
        if spare is not None:
            append(spare)
    return step
