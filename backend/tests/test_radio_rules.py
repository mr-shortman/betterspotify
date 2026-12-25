"""Which songs a radio picks and when it loads them."""

from collections import Counter
from itertools import pairwise
from typing import Any

from homejam import queue_rules
from homejam.queue_rules import KEEP_PLAYED, QueueState
from homejam.radio_rules import (
    AHEAD,
    DISLIKED,
    Opinions,
    RadioEntry,
    artist_key,
    fuse,
    plan,
    select,
    sort_waiting,
)

SEED = RadioEntry(youtube_id="seed", title="Lisa", artists=["Von Wegen Lisbeth"], duration_s=205)


def song(name: str, artist: str | None = None, **values: Any) -> RadioEntry:
    values = {"duration_s": 200, "youtube_id": f"id-{name}-{artist}"} | values
    return RadioEntry(title=name, artists=[artist or f"Artist {name}"], **values)


def titles(entries: list[RadioEntry]) -> list[str]:
    return [entry.title for entry in entries]


# --- picking --------------------------------------------------------------------------------------------


def test_the_order_of_the_suggestions_stays() -> None:
    songs = [song(str(number)) for number in range(40)]
    assert titles(select(SEED, songs)) == [str(number) for number in range(25)]


def test_the_song_itself_copies_and_covers_are_left_out() -> None:
    songs = [
        song("Lisa", "Von Wegen Lisbeth", youtube_id="seed"),
        song("Lisa (Live)", "Von Wegen Lisbeth"),
        song("lisa", "A Cover Band", duration_s=300),
        song("Cold Heart (PNAU Remix)", "Elton John"),
        song("Cold Heart", "Elton John", duration_s=260),
        song("Cold Heart (Karaoke)", "Party Tyme", duration_s=203),
        # The name alone is not enough when both have something in brackets.
        song("Heart (Of Gold)", "Neil Young", duration_s=187),
        song("Heart (Shaped Box)", "Nirvana", duration_s=281),
    ]
    assert titles(select(SEED, songs, mostly_new=False)) == [
        "Cold Heart (PNAU Remix)",
        "Heart (Of Gold)",
        "Heart (Shaped Box)",
    ]


def test_no_artist_twice_in_a_row_and_only_a_few_songs_of_each() -> None:
    seed_artist = SEED.artists[0]
    songs = [song(f"own {number}", seed_artist) for number in range(6)]
    songs += [song(f"kk {number}", "Kraftklub") for number in range(5)]
    songs += [song(str(number)) for number in range(10)]
    chosen = select(SEED, songs)
    artists = [artist_key(entry) for entry in chosen]
    assert Counter(artists).most_common(2) == [(artist_key(SEED), 3), ("kraftklub", 2)]
    assert artists[0] != artist_key(SEED)
    assert all(a != b for a, b in pairwise(artists))


def test_the_next_round_goes_on_after_the_last_one() -> None:
    used = [song("a", "Kraftklub"), song("b", "CRO")]
    chosen = select(SEED, [song("a", "Kraftklub"), song("c", "CRO"), song("d", "Kraftklub")], used)
    assert titles(chosen) == ["d", "c"]


def test_recently_heard_songs_are_left_out() -> None:
    assert titles(select(SEED, [song("a"), song("b")], recent={"id-a-None"})) == ["b"]


def test_at_least_half_of_the_songs_are_new() -> None:
    known = [song(f"known {number}", known=True) for number in range(30)]
    new = [song(f"new {number}") for number in range(30)]
    chosen = select(SEED, [*known, *new])
    assert len(chosen) == 25
    assert sum(entry.known for entry in chosen) == 12
    chosen = select(SEED, [*known, *new[:4]])
    assert Counter(entry.known for entry in chosen) == {True: 4, False: 4}
    assert len(select(SEED, known, mostly_new=False)) == 25


# --- several sources and opinions -----------------------------------------------------------------------


def test_what_several_sources_suggest_comes_first() -> None:
    ranks = {"seed": {"a": 0, "b": 1, "both": 9}, "other": {"c": 0, "both": 9}}
    assert fuse(ranks, {"seed": 1, "other": 0.5}) == ["both", "a", "b", "c"]
    # About the first song YouTube knows little.
    assert fuse(ranks, {"seed": 0.3, "other": 0.5}) == ["both", "c", "a", "b"]
    assert fuse({"seed": ranks["seed"]}, {"seed": 1}) == ["a", "b", "both"]


def waiting(count: int = 6) -> list[RadioEntry]:
    return [song(str(n), f"Artist {n % 3}", place=n, sources=["xy"[n % 2]]) for n in range(1, count + 1)]


def test_without_an_opinion_the_order_stays() -> None:
    assert titles(sort_waiting(waiting())) == ["1", "2", "3", "4", "5", "6"]


def test_skipping_moves_songs_like_it_back() -> None:
    skipped = song("old", "Artist 1", result="skipped", queued=True, state="ready", sources=["x"])
    songs = [skipped, *waiting()]
    # 1 and 4 are of the same artist, 2, 4 and 6 of the same source.
    order = titles(sort_waiting(songs))
    assert order[0] == "old"
    assert order.index("4") == 6 and order.index("3") < order.index("2")
    # Once more does not add up.
    assert titles(sort_waiting(sort_waiting(songs))) == order


def test_hearing_moves_songs_like_it_forward() -> None:
    heard = song("old", "Artist 0", result="heard", queued=True, state="ready", sources=["y"])
    loading = song("on its way", state="loading")
    order = titles(sort_waiting([heard, loading, *waiting()]))
    assert order[:3] == ["old", "on its way", "3"]


def test_a_source_that_is_only_skipped_is_disliked() -> None:
    def liking(*results: str) -> float:
        return Opinions([song(r, result=r, sources=["x"]) for r in results]).of_source("x")

    assert liking() == 1
    assert liking("skipped") > DISLIKED > liking("skipped", "skipped")
    assert liking("skipped", "skipped", "heard") > DISLIKED


# --- loading --------------------------------------------------------------------------------------------


def test_songs_that_are_there_play_while_others_load() -> None:
    entries = [song("new 1"), song("there", track_id=7, known=True), song("new 2"), song("new 3")]
    step = plan(entries, 0, None, can_load=True)
    assert titles(step.append) == ["there"]
    assert titles(step.load) == ["new 1", "new 2"]
    assert len(step.append) + len(step.load) == AHEAD


def test_a_song_that_is_there_always_follows() -> None:
    entries = [*(song(f"new {number}") for number in range(5)), song("there", track_id=7)]
    step = plan(entries, 0, None, can_load=True)
    assert titles(step.load) == ["new 0", "new 1", "new 2"]
    assert titles(step.append) == ["there"]


def test_nothing_happens_with_enough_songs_ahead() -> None:
    entries = [song("new"), song("there", track_id=7)]
    step = plan(entries, AHEAD, None, can_load=True)
    assert (step.append, step.load) == ([], [])
    entries.insert(0, song("loading", state="loading"))
    step = plan(entries, AHEAD - 1, None, can_load=True)
    assert (step.append, step.load) == ([], [])


def test_without_loading_only_songs_that_are_there_are_used() -> None:
    entries = [song("new"), *(song(f"there {number}", track_id=number) for number in range(5))]
    step = plan(entries, 1, None, can_load=False)
    assert titles(step.append) == ["there 0", "there 1"]
    assert step.load == []


def test_a_loaded_song_waits_when_its_artist_plays_before() -> None:
    entries = [
        song("same", "Kraftklub", state="ready", track_id=1),
        song("other", "CRO", state="ready", track_id=2),
    ]
    assert titles(plan(entries, 1, "kraftklub", can_load=True).append) == ["other", "same"]
    assert titles(plan(entries[:1], 1, "kraftklub", can_load=True).append) == []
    # Better than silence.
    assert titles(plan(entries[:1], 0, "kraftklub", can_load=True).append) == ["same"]


# --- the queue ------------------------------------------------------------------------------------------


def state(queue: list[int], index: int, **values: Any) -> QueueState:
    base = {"original_queue": None, "shuffle": False, "repeat": "off", "position_ms": 0}
    return QueueState(queue=queue, index=index, **(base | values))


def test_the_context_goes_on_behind_everything_else() -> None:
    changes = queue_rules.extend_context(state([1, 8, 2], 0, queued=[1]), [3, 4])
    assert changes == {"queue": [1, 8, 2, 3, 4], "queued": [1], "index": 0}
    assert queue_rules.extend_context(state([1], 0), []) == {}


def test_new_songs_take_the_place_of_those_that_wait() -> None:
    # 2 played already, and the second 3 was queued by the user.
    before = state([2, 1, 3, 8, 3, 2], 1, queued=[2])
    changes = queue_rules.extend_context(before, [5], {2, 3})
    assert changes == {"queue": [2, 1, 3, 8, 5], "queued": [2], "index": 1}
    assert queue_rules.extend_context(before, [], {2, 3}) == {}
    shuffled = state([2, 3, 1], 0, original_queue=[1, 2, 3], shuffle=True)
    changes = queue_rules.extend_context(shuffled, [4], {3})
    assert (changes["queue"], changes["original_queue"]) == ([2, 1, 4], [1, 2, 4])


def test_a_shuffled_context_goes_on_in_both_orders() -> None:
    changes = queue_rules.extend_context(state([2, 3, 1], 0, original_queue=[1, 2, 3], shuffle=True), [4])
    assert (changes["queue"], changes["original_queue"]) == ([2, 3, 1, 4], [1, 2, 3, 4])


def test_what_played_long_ago_leaves_the_queue() -> None:
    queue = list(range(KEEP_PLAYED + 11))
    changes = queue_rules.extend_context(state(queue, KEEP_PLAYED + 10, original_queue=queue), [900])
    assert changes["queue"] == [*range(10, KEEP_PLAYED + 11), 900]
    assert changes["original_queue"] == changes["queue"]
    assert changes["queue"][changes["index"]] == KEEP_PLAYED + 10
