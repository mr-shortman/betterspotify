"""How the server mixes a list: by chance, but what was heard lately tends to come later, and songs of one
artist do not stand next to each other.

The apps mix by chance alone, so that the music starts at once and without a connection. The server puts
their order right afterwards (`PlayerHub`)."""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Callable, Hashable, Mapping, Sequence
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from homejam.models import PlayHistory

# A song that was heard longer ago than this counts like one that was never heard.
FRESH_AFTER = timedelta(days=14)
# What was heard just now still has a chance.
LEAST_WEIGHT = 0.1


def weights(db: Session, user_id: int, now: datetime) -> dict[int, float]:
    """How likely the songs come early that the user heard lately; all others have the weight 1."""
    rows = db.execute(
        select(PlayHistory.track_id, func.max(PlayHistory.played_at))
        .where(PlayHistory.user_id == user_id, PlayHistory.played_at > now - FRESH_AFTER)
        .group_by(PlayHistory.track_id)
    )
    return {track_id: max(LEAST_WEIGHT, (now - played_at) / FRESH_AFTER) for track_id, played_at in rows}


def draw[T](items: Sequence[T], weight: Callable[[T], float], rand: Callable[[], float]) -> list[T]:
    """All items by chance; the heavier ones tend to come first."""
    # `rand` may return 0, which has no logarithm.
    places = [math.log(1 - rand()) / weight(item) for item in items]
    return [items[at] for at in sorted(range(len(items)), key=lambda at: -places[at])]


def spread[T](items: Sequence[T], artist_of: Callable[[T], Hashable], last: Hashable = None) -> list[T]:
    """The same order, but not twice the same artist in a row as far as possible. `last` is the artist of the
    song before."""
    rest = list(items)
    left = Counter(artist_of(item) for item in rest)
    result: list[T] = []
    while rest:
        most = max(left, key=left.__getitem__)
        # Somebody with more than half of the rest has to come now, or some of the songs meet at the end.
        only = most if left[most] * 2 > len(rest) and most != last else None
        at = next(
            (
                at
                for at, item in enumerate(rest)
                if (artist_of(item) == only if only is not None else artist_of(item) != last)
            ),
            0,
        )
        item = rest.pop(at)
        last = artist_of(item)
        left[last] -= 1
        result.append(item)
    return result


def mix(
    track_ids: Sequence[int],
    last: int | None,
    artists: Mapping[int, int],
    weight: Mapping[int, float],
    rand: Callable[[], float],
) -> list[int]:
    """The tracks in their new order; `last` is the track before them."""
    drawn = draw(track_ids, lambda track_id: weight.get(track_id, 1.0), rand)
    return spread(drawn, artists.get, artists.get(last) if last is not None else None)
