"""What the queue commands of native apps do (SPEC §5.4): the rules of `frontend/src/player/store.ts` on track
ids. Both sides run the cases of `shared/queue-cases.json`; change them together.

Every function gets the current state and returns the fields that change, or an empty dict.
"""

from __future__ import annotations

import random
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

MAX_QUEUE = 1000
KEEP_BEFORE = 100
RESTART_AFTER_MS = 3000

Changes = dict[str, Any]


@dataclass(frozen=True)
class QueueState:
    queue: list[int]
    original_queue: list[int] | None
    index: int
    shuffle: bool
    repeat: str
    position_ms: int

    @property
    def current(self) -> int | None:
        return self.queue[self.index] if 0 <= self.index < len(self.queue) else None


def _find(queue: list[int], track_id: int | None) -> int:
    return queue.index(track_id) if track_id is not None and track_id in queue else -1


def _limit(queue: list[int], index: int) -> tuple[list[int], int]:
    if len(queue) <= MAX_QUEUE:
        return queue, index
    start = max(0, index - KEEP_BEFORE)
    return queue[start : start + MAX_QUEUE], index - start


def _insert_after(queue: list[int], index: int, track_ids: list[int]) -> list[int]:
    at = max(0, index + 1)
    return [*queue[:at], *track_ids, *queue[at:]]


def _start(track_ids: list[int], index: int) -> Changes:
    queue, index = _limit(track_ids, index)
    return {
        "queue": queue,
        "original_queue": None,
        "index": index,
        "shuffle": False,
        "is_playing": bool(queue),
        "position_ms": 0,
    }


def play_context(track_ids: list[int], index: int, ready: set[int]) -> Changes:
    clicked = track_ids[index] if 0 <= index < len(track_ids) else None
    playable = [track_id for track_id in track_ids if track_id in ready]
    start = _find(playable, clicked)
    if start < 0:
        start = min(max(index, 0), len(playable) - 1)
    return _start(playable, start)


def play_next(state: QueueState, track_ids: list[int]) -> Changes:
    if not track_ids:
        return {}
    if not state.queue:
        return _start(track_ids, 0)
    queue, index = _limit(_insert_after(state.queue, state.index, track_ids), state.index)
    changes: Changes = {"queue": queue, "index": index}
    if state.shuffle and state.original_queue is not None:
        at = max(0, _find(state.original_queue, state.current)) if state.current is not None else state.index
        changes["original_queue"] = _limit(_insert_after(state.original_queue, at, track_ids), at)[0]
    return changes


def add_to_queue(state: QueueState, track_ids: list[int]) -> Changes:
    if not track_ids:
        return {}
    if not state.queue:
        return _start(track_ids, 0)
    queue, index = _limit([*state.queue, *track_ids], state.index)
    changes: Changes = {"queue": queue, "index": index}
    if state.shuffle and state.original_queue is not None:
        at = _find(state.original_queue, state.current)
        changes["original_queue"] = _limit([*state.original_queue, *track_ids], at)[0]
    return changes


def set_shuffle(state: QueueState, on: bool, rand: Callable[[], float] = random.random) -> Changes:
    if on == state.shuffle:
        return {}
    if on:
        return {
            "queue": _shuffle_rest(state.queue, state.index, rand),
            "original_queue": state.queue,
            "index": state.index,
            "shuffle": True,
        }
    original = state.original_queue if state.original_queue is not None else state.queue
    index = _find(original, state.current)
    if index < 0:
        index = min(max(state.index, -1), len(original) - 1)
    return {"queue": original, "original_queue": None, "index": index, "shuffle": False}


def _shuffle_rest(queue: list[int], index: int, rand: Callable[[], float]) -> list[int]:
    """Fisher-Yates over everything after `index`."""
    split = min(max(index, -1), len(queue) - 1)
    rest = queue[split + 1 :]
    for i in range(len(rest) - 1, 0, -1):
        j = int(rand() * (i + 1))
        rest[i], rest[j] = rest[j], rest[i]
    return [*queue[: split + 1], *rest]


def move(state: QueueState, source: int, target: int) -> Changes:
    """Only entries after the current one can be moved."""
    first = state.index + 1 if state.index >= 0 else 0
    last = len(state.queue)
    if source == target or not first <= source < last or not first <= target < last:
        return {}
    queue = list(state.queue)
    queue.insert(target, queue.pop(source))
    return {"queue": queue, "index": state.index}


def remove(state: QueueState, index: int) -> Changes:
    if not 0 <= index < len(state.queue) or index == state.index:
        return {}
    changes: Changes = {
        "queue": [*state.queue[:index], *state.queue[index + 1 :]],
        "index": state.index - 1 if index < state.index else state.index,
    }
    if state.original_queue is not None:
        original = list(state.original_queue)
        if state.queue[index] in original:
            original.remove(state.queue[index])
        changes["original_queue"] = original
    return changes


def clear_upcoming(state: QueueState) -> Changes:
    """Drops everything after the current entry."""
    queue = state.queue[: state.index + 1]
    if len(queue) == len(state.queue):
        return {}
    changes: Changes = {"queue": queue, "index": state.index}
    if state.original_queue is not None:
        changes["original_queue"] = [track_id for track_id in state.original_queue if track_id in queue]
    return changes


def jump(state: QueueState, index: int) -> Changes:
    """Plays an entry that is already in the queue."""
    if not 0 <= index < len(state.queue):
        return {}
    return {"index": index, "is_playing": True, "position_ms": 0}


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
    return {"index": index, "position_ms": 0}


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
    return {"index": index, "position_ms": 0}
