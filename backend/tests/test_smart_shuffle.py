"""How the server mixes a list, and the songs the smart shuffle adds to it."""

from __future__ import annotations

import random
from collections.abc import Callable
from datetime import timedelta
from itertools import pairwise
from typing import Any

import pytest
from fastapi.testclient import TestClient

from homejam import mood, queue_rules, shuffle
from homejam.config import Settings
from homejam.models import PlayHistory, Track, User, utcnow
from homejam.queue_rules import QueueState
from tests.helpers import db_session
from tests.player_helpers import Browser, Player, drain
from tests.test_radio_mood import HARD, LISTEN, SAD, Library, axis

# --- the order --------------------------------------------------------------------------------------------


def test_what_was_heard_lately_tends_to_come_later() -> None:
    rand = random.Random(1).random
    heard = {1: shuffle.LEAST_WEIGHT}
    places = [shuffle.draw(range(1, 11), lambda id_: heard.get(id_, 1.0), rand).index(1) for _ in range(500)]
    assert sum(places) / len(places) > 7
    # It is still chance.
    assert 0 in places


@pytest.mark.parametrize("number", [0.0, 0.5, 1 - 2**-53])
def test_every_random_number_gives_an_order(number: float) -> None:
    assert sorted(shuffle.draw([1, 2, 3], lambda _: 1.0, lambda: number)) == [1, 2, 3]


@pytest.mark.parametrize(
    ("artists", "last", "repeats"),
    [
        ("AAABBB", None, 0),
        ("ABCAAA", None, 1),
        ("AAAB", "A", 2),
        ("AABBC", "A", 0),
        ("AAAA", None, 3),
        ("", "A", 0),
    ],
)
def test_an_artist_follows_itself_only_when_it_must(artists: str, last: str | None, repeats: int) -> None:
    result = shuffle.spread(artists, lambda artist: artist, last)
    assert sorted(result) == sorted(artists)
    row = [last, *result]
    assert sum(a == b for a, b in pairwise(row)) == repeats


def test_a_large_list_is_spread_in_time() -> None:
    rand = random.Random(2)
    items = [(number, rand.choice("ABCDEFGH")) for number in range(1000)]
    result = shuffle.spread(items, lambda item: item[1])
    assert sorted(result) == sorted(items)
    assert not any(a[1] == b[1] for a, b in pairwise(result))


def state(queue: list[int], index: int = 0, **values: Any) -> QueueState:
    base = {"original_queue": sorted(queue), "shuffle": True, "repeat": "off", "position_ms": 0}
    return QueueState(queue=queue, index=index, **{**base, **values})


def backwards(track_ids: list[int], last: int | None) -> list[int]:
    return track_ids[::-1]


def test_the_next_track_stays_when_it_is_of_another_artist() -> None:
    artists = {1: 1, 2: 2, 3: 1, 4: 2}
    assert queue_rules.arrange(state([1, 2, 3, 4]), backwards, artists)["queue"] == [1, 2, 4, 3]
    assert queue_rules.arrange(state([1, 3, 2, 4]), backwards, artists)["queue"] == [1, 4, 2, 3]


def test_what_is_queued_stays_where_it_is() -> None:
    changes = queue_rules.arrange(state([1, 9, 2, 3], original_queue=[1, 2, 3], queued=[1]), backwards, {})
    assert (changes["queue"], changes["queued"], changes["index"]) == ([1, 9, 3, 2], [1], 0)
    assert queue_rules.arrange(state([1]), backwards, {}) == {}


# --- suggestions in the queue --------------------------------------------------------------------------


def mixed(queue: QueueState, suggestions: list[int], every: int, **artists: int) -> list[int]:
    of = {int(name[1:]): artist for name, artist in artists.items()}
    changes = queue_rules.mix_in(queue, suggestions, every, {id_: of.get(id_, id_) for id_ in range(100)})
    return list(changes.get("queue", queue.queue))


@pytest.mark.parametrize(
    ("every", "expected"),
    [
        (1, [1, 2, 50, 3, 51, 4, 52, 5, 53, 6, 54]),
        (2, [1, 2, 50, 3, 4, 51, 5, 6, 52]),
        (3, [1, 2, 3, 50, 4, 5, 6, 51]),
        (10, [1, 2, 3, 4, 5, 6]),
    ],
)
def test_one_suggestion_after_so_many_songs(every: int, expected: list[int]) -> None:
    assert mixed(state([1, 2, 3, 4, 5, 6]), list(range(50, 60)), every) == expected


def test_another_number_changes_only_what_waits() -> None:
    playing = state([1, 50, 2, 51, 3, 52, 4, 5, 6], 2, original_queue=[1, 2, 3, 4, 5, 6])
    # 51 comes next and stays; the others are used again.
    assert mixed(playing, [60, 61], 2) == [1, 50, 2, 51, 3, 4, 52, 5, 6, 60]
    # Nothing fits any more, for example after all songs were deleted.
    assert mixed(state([1, 2, 3, 50, 4], original_queue=[1, 2, 3, 4]), [], 3) == [1, 2, 3, 50, 4]


def test_a_suggestion_does_not_double_an_artist_or_a_song() -> None:
    queue = state([1, 2, 3, 4], original_queue=[1, 2, 3, 4, 5])
    assert mixed(queue, [5, 2, 50, 51], 2, t50=3) == [1, 2, 51, 3, 4, 50]
    # What the user queued does not count as a song of the list.
    queued = state([1, 9, 2, 3], original_queue=[1, 2, 3], queued=[1])
    assert mixed(queued, [9, 50], 2) == [1, 9, 2, 50, 3]


def test_a_full_queue_stays_within_the_limit() -> None:
    changes = queue_rules.mix_in(
        state(list(range(1000))), list(range(2000, 2400)), 3, {id_: id_ for id_ in range(2400)}
    )
    assert len(changes["queue"]) == queue_rules.MAX_QUEUE


# --- sessions -----------------------------------------------------------------------------------------------


class Playlist:
    """A playlist of the sad songs in the library of bob (`test_radio_mood.Library`)."""

    def __init__(self, library: Library, player: Player) -> None:
        self.library = library
        self.http = library.http
        self.browser = Browser(player, library.http, "bob", "b")
        self.names = {id_: name for name, id_ in library.ids.items()}
        self.tracks = [library.ids[name] for name in ("Seed", "Sad 0", "Sad 1", "Folk 0", "Folk 1")]
        self.id = self.http.post("/api/playlists", json={"name": "Mix"}).json()["id"]
        added = self.http.post(f"/api/playlists/{self.id}/tracks", json={"track_ids": self.tracks})
        assert added.status_code < 300, added.text

    def play(self, context: dict[str, Any] | None = None, **changes: Any) -> dict[str, Any]:
        response = self.browser.patch(
            **{
                "queue": self.tracks,
                "original_queue": self.tracks,
                "queued": [],
                "index": 0,
                "position_ms": 0,
                "is_playing": True,
                "context": context or {"type": "playlist", "id": self.id},
                "shuffle": True,
                "smart_shuffle": True,
                **changes,
            }
        )
        assert response.status_code == 200, response.text
        result: dict[str, Any] = response.json()
        return result

    @property
    def queue(self) -> dict[str, Any]:
        result: dict[str, Any] = self.http.get("/api/player/queue").json()
        return result

    @property
    def suggested(self) -> list[int]:
        return [id_ for id_ in self.queue["queue"] if id_ not in self.queue["original_queue"]]


@pytest.fixture
def playlist(
    admin_client: TestClient,
    client_factory: Callable[[str], TestClient],
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> Playlist:
    monkeypatch.setattr(mood, "axes", lambda: (LISTEN.key, axis(SAD), axis(HARD)))
    return Playlist(Library(admin_client, client_factory("bob"), settings), Player(admin_client))


def test_a_playlist_gets_songs_that_go_with_it(playlist: Playlist) -> None:
    drain(playlist.browser.events)
    playlist.play()
    queue = playlist.queue
    assert sorted(queue["original_queue"]) == sorted(playlist.tracks)
    assert queue["queue"][0] == playlist.tracks[0]
    assert [id_ in playlist.tracks for id_ in queue["queue"]] == [True, True, True, False, True, True]
    assert queue["queued"] == []
    # The app that plays learns of them, too.
    assert "player" in [event.type for event in drain(playlist.browser.events)]


def test_the_number_of_suggestions_is_a_setting(playlist: Playlist) -> None:
    playlist.play()
    me = playlist.http.patch("/api/me", json={"smart_shuffle_every": 1})
    assert (me.status_code, me.json()["smart_shuffle_every"]) == (200, 1)
    # Also in the queue that plays: after every song but the first, whose successor stays.
    assert len(playlist.suggested) == 4
    playlist.http.patch("/api/me", json={"smart_shuffle_every": 10})
    assert playlist.suggested == []
    for wrong in (0, 11, None):
        assert playlist.http.patch("/api/me", json={"smart_shuffle_every": wrong}).status_code == 422


def test_shuffle_can_become_smart_later_and_forgets_the_suggestions(playlist: Playlist) -> None:
    playlist.play(smart_shuffle=False)
    before = playlist.queue["queue"]
    assert playlist.suggested == []
    assert playlist.browser.patch(smart_shuffle=True).json()["smart_shuffle"] is True
    after = playlist.queue["queue"]
    assert len(playlist.suggested) == 1
    assert [id_ for id_ in after if id_ in playlist.tracks] == before
    # An older app knows only shuffle.
    off = playlist.browser.patch(shuffle=False, queue=playlist.tracks, index=0, original_queue=None).json()
    assert (off["shuffle"], off["smart_shuffle"]) == (False, False)


def test_a_native_command_switches_it_on(playlist: Playlist) -> None:
    playlist.play(shuffle=False, smart_shuffle=False, original_queue=None)
    command = {"type": "shuffle", "on": True, "smart": True}
    session = playlist.http.post(
        "/api/player/command", json={"client_id": "b", "command_id": "1", "command": command}
    ).json()
    assert (session["shuffle"], session["smart_shuffle"]) == (True, True)
    assert len(playlist.suggested) == 1


def test_only_playlists_and_liked_songs_get_suggestions(playlist: Playlist) -> None:
    for kind in ("album", "artist", "tracks"):
        playlist.play({"type": kind, "id": 1})
        assert playlist.suggested == []
    for track_id in (*playlist.tracks, playlist.library.ids["Sad 2"]):
        playlist.http.put(f"/api/likes/{track_id}")
    playlist.play({"type": "liked", "id": None})
    assert len(playlist.suggested) == 1
    # It is liked, although the queue does not hold it.
    assert playlist.library.ids["Sad 2"] not in playlist.suggested


def test_another_version_is_no_suggestion(playlist: Playlist) -> None:
    playlist.http.patch("/api/me", json={"smart_shuffle_every": 1})
    with db_session(playlist.library.client) as db:
        for name in ("Sad 2", "Sadder 0"):
            db.get_one(Track, playlist.library.ids[name]).title = "Sad 0 (Radio Edit)"
        db.commit()
    for _ in range(5):
        playlist.play()
        names = {playlist.names[id_] for id_ in playlist.suggested}
        assert names and not names & {"Sad 2", "Sadder 0"}


def test_songs_of_others_are_never_suggested(playlist: Playlist) -> None:
    playlist.http.patch("/api/me", json={"smart_shuffle_every": 1})
    hidden = [id_ for name, id_ in playlist.library.ids.items() if not name.startswith("Folk")]
    with db_session(playlist.library.client) as db:
        admin = db.query(User).filter(User.role == "admin").one().id
        for id_ in set(hidden) - set(playlist.tracks):
            db.get_one(Track, id_).private_to = admin
        db.commit()
    playlist.play()
    assert not set(playlist.suggested) & set(hidden)


def test_without_an_analyzer_there_is_only_the_order(
    playlist: Playlist, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(mood, "axes", lambda: ("another model", axis(SAD), axis(HARD)))
    assert playlist.play()["smart_shuffle"] is True
    assert sorted(playlist.queue["queue"]) == sorted(playlist.tracks)


def test_a_list_begins_in_the_order_of_the_server(
    playlist: Playlist, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[list[int], int | None]] = []

    def reverse(track_ids: list[int], last: int | None, *_: Any) -> list[int]:
        calls.append((list(track_ids), last))
        return track_ids[::-1]

    monkeypatch.setattr(shuffle, "mix", reverse)
    first, second, *rest = playlist.tracks
    playlist.play(smart_shuffle=False)
    assert playlist.queue["queue"] == [first, second, *rest[::-1]]
    assert calls == [(rest, second)]
    # Moving, skipping and going round are not a new beginning.
    order = playlist.queue["queue"]
    playlist.browser.patch(queue=[order[0], order[2], order[1], *order[3:]], queued=[], index=0)
    playlist.browser.patch(index=1, position_ms=0)
    playlist.browser.patch(index=0, position_ms=0)
    assert len(calls) == 1
    # The same list again is one.
    playlist.play(smart_shuffle=False)
    assert len(calls) == 2


def test_the_weights_come_from_the_own_plays(playlist: Playlist) -> None:
    seed, other, third, *_ = playlist.tracks
    bob = playlist.library.id
    with db_session(playlist.library.client) as db:
        admin = db.query(User).filter(User.role == "admin").one().id
        for user_id, track_id, days in (
            (bob, seed, 0),
            (bob, other, 7),
            (bob, other, 9),
            (bob, third, 20),
            (admin, third, 1),
        ):
            played_at = utcnow() - timedelta(days=days)
            db.add(PlayHistory(user_id=user_id, track_id=track_id, played_at=played_at, played_ms=60000))
        db.commit()
        weights = shuffle.weights(db, bob, utcnow())
    assert weights == {seed: shuffle.LEAST_WEIGHT, other: pytest.approx(0.5, abs=0.01)}
