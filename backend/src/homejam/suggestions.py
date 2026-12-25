"""What the home page suggests: songs and albums of the library that fit what the user hears.

Only the plays and likes of the user count, never what others hear. The rows are the same all day, although
the home page is loaded again after every play: plays of today do not count yet, and what looks random
follows from the day and the id."""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Callable, Collection, Hashable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from hashlib import blake2b
from typing import Protocol

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from homejam.models import Like, PlayHistory, Track, User
from homejam.visibility import in_library

# "Because you heard …": so many rows, from songs of these days.
SIMILAR_ROWS = 2
SIMILAR_DAYS = 14
# So many songs are tried: not all of them are analyzed, and some have nothing that fits.
SIMILAR_TRIES = 6
RADIO_DAYS = 30
RADIO_LIMIT = 10
ALBUM_LIMIT = 12
# An album somebody heard this recently is no suggestion.
ALBUM_DAYS = 30
MIN_ALBUM_TRACKS = 3
TRACK_LIMIT = 20
# With fewer songs a row looks like a mistake.
MIN_ROW = 4
PER_ARTIST = 2
# How long ago a play still tells which artists the user likes.
TASTE_DAYS = 90


class SimilarSongs(Protocol):
    def similar(self, db: Session, user_id: int, track: Track, limit: int) -> list[int] | None: ...


@dataclass
class Suggestions:
    """Ids of tracks and albums."""

    # The song that was heard, and what sounds like it.
    similar: list[tuple[int, list[int]]] = field(default_factory=list)
    albums: list[int] = field(default_factory=list)
    unheard: list[int] = field(default_factory=list)
    radio_songs: list[int] = field(default_factory=list)


@dataclass(frozen=True)
class _Song:
    id: int
    artist_id: int
    album_id: int | None
    uploaded: bool
    private_to: int | None


@dataclass
class _Picker:
    """Draws without luck: the same user gets the same all day."""

    user_id: int
    day: datetime

    def order[T](
        self, kind: str, items: Iterable[T], key: Callable[[T], int], weight: Callable[[T], float]
    ) -> list[T]:
        """All items in an order in which heavier ones tend to come first. An item that is gone does not
        change the order of the others."""

        def place(item: T) -> float:
            text = f"{self.user_id}-{self.day.date()}-{kind}-{key(item)}"
            number = int.from_bytes(blake2b(text.encode(), digest_size=8).digest())
            return math.log((number + 1) / 2**64) / weight(item)

        return sorted(items, key=place, reverse=True)


def _limited[T](items: Iterable[T], group: Callable[[T], Hashable], per_group: int, limit: int) -> list[T]:
    """The first ones, but not too many of the same group."""
    counts: Counter[Hashable] = Counter()
    chosen: list[T] = []
    for item in items:
        if len(chosen) == limit:
            break
        if counts[group(item)] < per_group:
            counts[group(item)] += 1
            chosen.append(item)
    return chosen


def suggest(
    db: Session,
    user: User,
    now: datetime,
    sound: SimilarSongs | None = None,
    *,
    recently_added: Collection[int] = (),
    radio_seeds: Collection[int] = (),
) -> Suggestions:
    """`recently_added` are songs another row shows already, `radio_seeds` those that have a radio."""
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    heard = select(PlayHistory.id).where(PlayHistory.user_id == user.id, PlayHistory.played_at < today)
    # On the first day there is nothing else to go by.
    until = today if db.scalar(heard.limit(1)) is not None else now

    def plays_since(days: int) -> dict[int, int]:
        rows = db.execute(
            select(PlayHistory.track_id, func.count())
            .where(
                PlayHistory.user_id == user.id,
                PlayHistory.played_at < until,
                PlayHistory.played_at >= until - timedelta(days=days),
            )
            .group_by(PlayHistory.track_id)
        )
        return {track_id: count for track_id, count in rows}

    rows = db.execute(
        select(Track.id, Track.artist_id, Track.album_id, Track.uploaded, Track.private_to)
        .where(Track.status == "ready", in_library(user.id))
        .order_by(Track.id)
    )
    library = [_Song(*row) for row in rows]
    last_play = {
        track_id: played_at
        for track_id, played_at in db.execute(
            select(PlayHistory.track_id, func.max(PlayHistory.played_at))
            .where(PlayHistory.user_id == user.id, PlayHistory.played_at < until)
            .group_by(PlayHistory.track_id)
        )
    }
    likes = set(db.scalars(select(Like.track_id).where(Like.user_id == user.id, Like.created_at < until)))
    taste = plays_since(TASTE_DAYS)
    artists: Counter[int] = Counter()
    for track in library:
        artists[track.artist_id] += taste.get(track.id, 0) + 2 * (track.id in likes)

    picker = _Picker(user.id, today)

    def by_artist(song: _Song) -> float:
        return 0.2 + math.sqrt(artists[song.artist_id])

    result = Suggestions()
    result.similar = _similar(db, user, library, plays_since(SIMILAR_DAYS), picker, sound)
    result.albums = _albums(library, last_play, until, picker, artists)

    shown = set(recently_added).union(*(tracks for _, tracks in result.similar))
    unheard = [track for track in library if track.id not in last_play and track.id not in shown]
    chosen = _limited(
        picker.order("unheard", unheard, lambda track: track.id, by_artist),
        lambda track: track.artist_id,
        PER_ARTIST,
        TRACK_LIMIT,
    )
    result.unheard = [track.id for track in chosen] if len(chosen) >= MIN_ROW else []

    recent = plays_since(RADIO_DAYS)
    favorites = [
        track
        for track in library
        if (track.id in recent or track.id in likes)
        and track.id not in radio_seeds
        # Its title would have to go to YouTube (`RadioHub.start`).
        and not (track.uploaded and track.private_to is not None)
    ]
    ordered = picker.order(
        "radio",
        favorites,
        lambda track: track.id,
        lambda track: 1 + recent.get(track.id, 0) + 2 * (track.id in likes),
    )
    result.radio_songs = [
        track.id for track in _limited(ordered, lambda track: track.artist_id, 1, RADIO_LIMIT)
    ]
    return result


def _similar(
    db: Session,
    user: User,
    library: Sequence[_Song],
    plays: dict[int, int],
    picker: _Picker,
    sound: SimilarSongs | None,
) -> list[tuple[int, list[int]]]:
    if sound is None or not plays:
        return []
    artist_of = {track.id: track.artist_id for track in library}
    heard = [track_id for track_id in plays if track_id in artist_of]
    seeds = _limited(
        picker.order("similar", heard, lambda track_id: track_id, lambda track_id: plays[track_id]),
        lambda track_id: artist_of[track_id],
        1,
        SIMILAR_TRIES,
    )
    rows: list[tuple[int, list[int]]] = []
    shown = set(seeds)
    for seed_id in seeds:
        if len(rows) == SIMILAR_ROWS:
            break
        seed = db.get(Track, seed_id)
        found = sound.similar(db, user.id, seed, 3 * TRACK_LIMIT) if seed is not None else None
        fresh = [track_id for track_id in found or [] if track_id in artist_of and track_id not in shown]
        chosen = _limited(fresh, lambda track_id: artist_of[track_id], PER_ARTIST, TRACK_LIMIT)
        if len(chosen) >= MIN_ROW:
            rows.append((seed_id, chosen))
            shown.update(chosen)
    return rows


def _albums(
    library: Sequence[_Song],
    last_play: dict[int, datetime],
    until: datetime,
    picker: _Picker,
    artists: Counter[int],
) -> list[int]:
    """Albums the user has not heard for some time, or never, above all of artists they like."""
    counts: Counter[int] = Counter()
    # Of the artist with most of its songs: a compilation has none of its own.
    by: dict[int, Counter[int]] = {}
    recent: set[int] = set()
    for track in library:
        if track.album_id is None:
            continue
        counts[track.album_id] += 1
        by.setdefault(track.album_id, Counter())[track.artist_id] += 1
        if (played_at := last_play.get(track.id)) and played_at > until - timedelta(days=ALBUM_DAYS):
            recent.add(track.album_id)
    artist_of = {album_id: names.most_common(1)[0][0] for album_id, names in by.items()}
    candidates = [
        album_id for album_id, count in counts.items() if count >= MIN_ALBUM_TRACKS and album_id not in recent
    ]
    ordered = picker.order(
        "albums",
        candidates,
        lambda album_id: album_id,
        lambda album_id: 0.2 + math.sqrt(artists[artist_of[album_id]]),
    )
    return _limited(ordered, lambda album_id: artist_of[album_id], PER_ARTIST, ALBUM_LIMIT)
