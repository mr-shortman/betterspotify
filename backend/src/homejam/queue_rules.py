"""What the queue commands of native apps do: the rules of `frontend/src/player/store.ts` on track
ids. Both sides run the cases of `shared/queue-cases.json`; change them together.

The queue is one list in the order it plays. `queued` names the positions of the tracks the user put
there; the others come from the context (playlist, album, …). What is queued and has not played yet
always stands right after the current track. `original_queue` only holds tracks of the context.

Every function gets the current state and returns the fields that change, or an empty dict.
"""

from __future__ import annotations

import random
from collections.abc import Callable, Collection
from dataclasses import dataclass, field
from typing import Any

MAX_QUEUE = 1000
KEEP_BEFORE = 100
RESTART_AFTER_MS = 3000
# A radio goes on for hours: this many songs of it stay in front of the current one.
KEEP_PLAYED = 50

Changes = dict[str, Any]


# A track id and whether the user queued it.
Entry = tuple[int, bool]


@dataclass(frozen=True)
class QueueState:
    queue: list[int]
    original_queue: list[int] | None
    index: int
    shuffle: bool
    repeat: str
    position_ms: int
    queued: list[int] = field(default_factory=list)

    @property
    def entries(self) -> list[Entry]:
        queued = set(self.queued)
        return [(track_id, position in queued) for position, track_id in enumerate(self.queue)]

    @property
    def queued_end(self) -> int:
        """The position after the queued tracks that come next."""
        queued = set(self.queued)
        end = self.index + 1
        while end < len(self.queue) and end in queued:
            end += 1
        return end


def _changes(entries: list[Entry], index: int) -> Changes:
    return {
        "queue": [track_id for track_id, _ in entries],
        "queued": [position for position, (_, queued) in enumerate(entries) if queued],
        "index": index,
    }


def _find(queue: list[int], track_id: int | None) -> int:
    return queue.index(track_id) if track_id is not None and track_id in queue else -1


def _limit[T](queue: list[T], index: int) -> tuple[list[T], int]:
    if len(queue) <= MAX_QUEUE:
        return queue, index
    start = max(0, index - KEEP_BEFORE)
    return queue[start : start + MAX_QUEUE], index - start


def _context(entries: list[Entry]) -> list[int]:
    return [track_id for track_id, queued in entries if not queued]


def _context_position(state: QueueState, original: list[int]) -> int:
    """Where the context stands in its original order; -1 when nothing of it has played."""
    played = _context(state.entries[: state.index + 1])
    if not played:
        return -1
    at = _find(original, played[-1])
    return at if at >= 0 else min(state.index, len(original) - 1)


def _start(entries: list[Entry], index: int, original: list[int] | None) -> Changes:
    """`original` is the order of the context when it is shuffled."""
    entries, index = _limit(entries, index)
    return _changes(entries, index) | {
        "original_queue": original,
        "shuffle": original is not None,
        "is_playing": bool(entries),
        "position_ms": 0,
    }


def play_context(
    state: QueueState,
    track_ids: list[int],
    index: int,
    ready: set[int],
    rand: Callable[[], float] = random.random,
    radio: bool = False,
) -> Changes:
    """What the user queued stays and plays after the first track of the new context. Shuffle stays on: the
    track at `index` begins and all others follow in any order. Only a radio has its own order."""
    clicked = track_ids[index] if 0 <= index < len(track_ids) else None
    playable = [track_id for track_id in track_ids if track_id in ready]
    start = _find(playable, clicked)
    if start < 0:
        start = min(max(index, 0), len(playable) - 1)
    queued = state.entries[state.index + 1 : state.queued_end]
    context: list[Entry] = [(track_id, False) for track_id in playable]
    if state.shuffle and not radio:
        others = _shuffled([position for position in range(len(context)) if position != start], rand)
        order = [start, *others[: max(0, MAX_QUEUE - 1 - len(queued))]] if context else []
        entries = [*(context[position] for position in order[:1]), *queued]
        entries += [context[position] for position in order[1:]]
        return _start(entries, 0 if entries else -1, [playable[position] for position in sorted(order)])
    entries = [*context[: start + 1], *queued, *context[start + 1 :]]
    return _start(entries, 0 if start < 0 and queued else start, None)


def _enqueue(state: QueueState, at: int, track_ids: list[int]) -> Changes:
    if not track_ids:
        return {}
    added: list[Entry] = [(track_id, True) for track_id in track_ids]
    if not state.queue:
        return _start(added, 0, [] if state.shuffle else None)
    entries = state.entries
    return _changes(*_limit([*entries[:at], *added, *entries[at:]], state.index))


def play_next(state: QueueState, track_ids: list[int]) -> Changes:
    return _enqueue(state, state.index + 1, track_ids)


def add_to_queue(state: QueueState, track_ids: list[int]) -> Changes:
    """After what is already queued, before the context goes on."""
    return _enqueue(state, state.queued_end, track_ids)


def extend_context(state: QueueState, track_ids: list[int], instead_of: Collection[int] = ()) -> Changes:
    """The context goes on with more tracks (radio), and what played long ago leaves. The new ones can take
    the place of tracks that have not played yet; what the user queued stays. Only the server does this, so
    the apps have no copy of this rule."""
    if not track_ids:
        return {}
    entries = [
        (track_id, queued)
        for position, (track_id, queued) in enumerate(state.entries)
        if position <= state.index or queued or track_id not in instead_of
    ]
    dropped = max(0, state.index - KEEP_PLAYED)
    added: list[Entry] = [(track_id, False) for track_id in track_ids]
    changes = _changes(*_limit([*entries[dropped:], *added], state.index - dropped))
    if state.original_queue is not None:
        original = list(state.original_queue)
        left = _context(state.entries)
        for track_id in _context(entries):
            left.remove(track_id)
        for track_id in [*left, *_context(entries[:dropped])]:
            if track_id in original:
                original.remove(track_id)
        changes["original_queue"] = [*original, *track_ids][-MAX_QUEUE:]
    return changes


def set_shuffle(state: QueueState, on: bool, rand: Callable[[], float] = random.random) -> Changes:
    """Only the context is shuffled, what is queued keeps its order and place."""
    if on == state.shuffle:
        return {}
    entries, end = state.entries, state.queued_end
    if on:
        rest: list[Entry] = [(track_id, False) for track_id in _context(entries[end:])]
        return _changes([*entries[:end], *_shuffled(rest, rand)], state.index) | {
            "original_queue": _context(entries),
            "shuffle": True,
        }
    original = state.original_queue if state.original_queue is not None else _context(entries)
    at = _context_position(state, original)
    context: list[Entry] = [(track_id, False) for track_id in original]
    # A queued track that plays now is not part of the original order.
    first = state.index if 0 <= state.index < len(entries) and entries[state.index][1] else state.index + 1
    index = at + state.index + 1 - first
    restored, index = _limit([*context[: at + 1], *entries[first:end], *context[at + 1 :]], index)
    return _changes(restored, index) | {"original_queue": None, "shuffle": False}


def _shuffled[T](entries: list[T], rand: Callable[[], float]) -> list[T]:
    """Fisher-Yates."""
    entries = list(entries)
    for i in range(len(entries) - 1, 0, -1):
        j = int(rand() * (i + 1))
        entries[i], entries[j] = entries[j], entries[i]
    return entries


def move(state: QueueState, source: int, target: int) -> Changes:
    """Only entries after the current one can be moved. An entry becomes queued or part of the context
    like the one whose place it takes."""
    first = state.index + 1 if state.index >= 0 else 0
    last = len(state.queue)
    if source == target or not first <= source < last or not first <= target < last:
        return {}
    entries = state.entries
    queued = entries[target][1]
    track_id, was_queued = entries.pop(source)
    entries.insert(target, (track_id, queued))
    changes = _changes(entries, state.index)
    if state.original_queue is not None and queued != was_queued:
        original = list(state.original_queue)
        if not queued:
            original.insert(_context_position(state, original) + 1, track_id)
        elif track_id in original:
            original.remove(track_id)
        changes["original_queue"] = original[:MAX_QUEUE]
    return changes


def remove(state: QueueState, index: int) -> Changes:
    if not 0 <= index < len(state.queue) or index == state.index:
        return {}
    entries = state.entries
    track_id, queued = entries.pop(index)
    changes = _changes(entries, state.index - 1 if index < state.index else state.index)
    if state.original_queue is not None and not queued:
        original = list(state.original_queue)
        if track_id in original:
            original.remove(track_id)
        changes["original_queue"] = original
    return changes


def clear_upcoming(state: QueueState, part: str = "all") -> Changes:
    """Drops what comes after the current entry: only what is `queued`, only the `context` or `all`."""
    entries, now, end = state.entries, state.index + 1, state.queued_end
    kept = entries[:end] if part == "context" else entries[:now]
    if part == "queued":
        kept = [*kept, *entries[end:]]
    if len(kept) == len(entries):
        return {}
    changes = _changes(kept, state.index)
    if state.original_queue is not None and part != "queued":
        context = set(_context(kept))
        changes["original_queue"] = [track_id for track_id in state.original_queue if track_id in context]
    return changes


def jump(state: QueueState, index: int) -> Changes:
    """Plays an entry that is already in the queue. When it belongs to the context, what is queued still
    comes next."""
    if not 0 <= index < len(state.queue):
        return {}
    changes: Changes = {"index": index, "is_playing": True, "position_ms": 0}
    if state.index <= index < state.queued_end:
        return changes
    entries = state.entries
    before = [entry for entry in entries[:index] if not entry[1]]
    after = [entry for entry in entries[index + 1 :] if not entry[1]]
    moved = [*before, entries[index], *entries[state.index + 1 : state.queued_end], *after]
    return changes if moved == entries else changes | _changes(moved, len(before))


def begin_again(state: QueueState, index: int) -> Changes:
    """The queue goes round and `index` is the next entry. What was queued has played and is dropped,
    unless there is nothing else."""
    entries = state.entries
    dropped = [position for position in state.queued if position != index]
    if index >= state.index or not dropped or len(state.queued) == len(entries):
        return {"index": index}
    kept = [entry for position, entry in enumerate(entries) if position not in dropped]
    return _changes(kept, index - sum(position < index for position in dropped))


def _next_index(state: QueueState) -> int | None:
    if state.index + 1 < len(state.queue):
        return state.index + 1
    return 0 if state.queue and state.repeat == "all" else None


def next_track(state: QueueState, ready: set[int]) -> Changes:
    index = _next_index(state)
    if index is None:
        index = next((i for i, track_id in enumerate(state.queue) if track_id in ready), None)
    if index is None:
        return {"is_playing": False, "position_ms": 0}
    return begin_again(state, index) | {"position_ms": 0}


def previous_track(state: QueueState) -> Changes:
    if state.position_ms > RESTART_AFTER_MS or state.index <= 0:
        return {"position_ms": 0}
    return {"index": state.index - 1, "position_ms": 0}


def ended(state: QueueState) -> Changes:
    if state.repeat == "one":
        return {"position_ms": 0, "is_playing": True}
    index = _next_index(state)
    if index is None:
        return {"is_playing": False, "position_ms": 0}
    return begin_again(state, index) | {"position_ms": 0}
