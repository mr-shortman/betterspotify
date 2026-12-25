"""Player session: changes, presence, transfer, claim."""

from collections.abc import Callable
from dataclasses import replace
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from homejam.errors import AppError
from homejam.models import Device, PlayerState, utcnow
from homejam.player import PlayerHub, without_tracks
from tests.helpers import db_session
from tests.player_helpers import Browser, Player, drain, make_tracks

Factory = Callable[..., TestClient]


@pytest.fixture
def player(client: TestClient) -> Player:
    return Player(client)


@pytest.fixture
def alice(client_factory: Factory, player: Player) -> TestClient:
    return client_factory("alice")


@pytest.fixture
def a(player: Player, alice: TestClient) -> Browser:
    return Browser(player, alice, "alice", "a")


@pytest.fixture
def b(player: Player, alice: TestClient) -> Browser:
    return Browser(player, alice, "alice", "b")


def code(response: Any) -> str:
    return str(response.json()["error"]["code"])


# --- sessions and changes -----------------------------------------------------------------------------


def test_new_user_has_an_empty_session(player: Player, a: Browser) -> None:
    session = a.session()
    assert session == {
        "epoch": player.hub.epoch,
        "seq": 0,
        "revision": 0,
        "queue_revision": 0,
        "index": -1,
        "track_id": None,
        "context": {"type": None, "id": None},
        "shuffle": False,
        "smart_shuffle": False,
        "repeat": "off",
        "is_playing": False,
        "position_ms": 0,
        "position_revision": 0,
        "duration_ms": None,
        "active": None,
        "pending": None,
        "notice": None,
        "notice_name": None,
    }
    assert a.http.get("/api/player/queue").json() == {
        "queue_revision": 0,
        "queue": [],
        "original_queue": None,
        "queued": [],
    }


def test_play_makes_the_caller_active_and_tells_the_others(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    tracks = make_tracks(client, 3)
    drain(a.events)
    drain(b.events)
    session = a.play(tracks, 1)
    assert session["revision"] == 1
    assert session["queue_revision"] == 1
    assert session["track_id"] == tracks[1]
    assert session["is_playing"] is True
    assert session["duration_ms"] == 200000
    assert session["active"]["id"] == "a"
    assert session["active"]["name"] == "Browser a"

    assert [event.type for event in drain(a.events)] == []
    [event] = drain(b.events)
    assert event.type == "player"
    assert event.data == session
    assert b.http.get("/api/player/queue").json()["queue"] == tracks


def test_position_runs_on_until_the_end_of_the_track(client: TestClient, player: Player, a: Browser) -> None:
    a.play(make_tracks(client, 1))
    player.clock.now += 12.5
    assert a.session()["position_ms"] == 12500
    player.clock.now += 1000
    assert a.session()["position_ms"] == 200000


def test_a_change_needs_the_current_revision(client: TestClient, a: Browser, b: Browser) -> None:
    a.play(make_tracks(client, 3))
    conflict = b.patch(base=0, shuffle=True)
    assert conflict.status_code == 409
    assert code(conflict) == "player_conflict"
    assert b.patch(shuffle=True).json()["shuffle"] is True


def test_position_revision_only_changes_with_the_position(client: TestClient, a: Browser, b: Browser) -> None:
    # Chance that leaves the order alone, so the server corrects nothing.
    a.player.hub.random = lambda: 0.0
    first = a.play(make_tracks(client, 3))
    shuffled = b.patch(shuffle=True).json()
    assert shuffled["revision"] == 2
    assert shuffled["position_revision"] == first["position_revision"]
    assert b.patch(position_ms=60000).json()["position_revision"] == 3
    skipped = b.patch(index=1).json()
    assert skipped["position_revision"] == 4
    assert skipped["position_ms"] == 0


def test_moving_the_current_track_within_the_queue_keeps_the_position(
    client: TestClient, player: Player, a: Browser
) -> None:
    tracks = make_tracks(client, 3)
    first = a.play(tracks, 1)
    player.clock.now += 10
    session = a.patch(queue=[tracks[1], tracks[2], tracks[0]], index=0).json()
    assert session["position_ms"] == 10000
    assert session["position_revision"] == first["position_revision"]


@pytest.mark.parametrize(
    "changes",
    [
        {"queue": [1]},
        {"queue": [1], "index": 1},
        {"queue": [1], "index": -1},
        {"queue": [], "index": 0},
        {"index": 5},
        {"queue": list(range(1001)), "index": 0},
        {"repeat": "sometimes"},
        {"position_ms": -1},
    ],
)
def test_invalid_changes_are_422(a: Browser, changes: dict[str, Any]) -> None:
    response = a.patch(**changes)
    assert response.status_code == 422
    assert code(response) == "validation_error"
    assert a.session()["revision"] == 0


def test_oversized_body_is_413(a: Browser) -> None:
    response = a.http.patch("/api/player", json={"padding": "x" * (256 * 1024)})
    assert response.status_code == 413
    assert code(response) == "too_large"


def test_deleted_tracks_in_a_new_queue_are_dropped_with_an_extra_revision(
    client: TestClient, a: Browser
) -> None:
    tracks = make_tracks(client, 2)
    session = a.play([999, *tracks], 1)
    assert session["revision"] == 2
    assert session["index"] == 0
    assert session["track_id"] == tracks[0]
    assert session["is_playing"] is True


def queue_of(browser: Browser) -> tuple[list[int], list[int]]:
    answer = browser.http.get("/api/player/queue").json()
    return answer["queue"], answer["queued"]


def test_deleting_a_track_keeps_what_is_queued(client: TestClient, player: Player, a: Browser) -> None:
    first, second, queued, last = make_tracks(client, 4)
    a.play([first, second, queued, last], 1, queued=[2])
    player.hub.track_deleted(first)
    assert queue_of(a) == ([second, queued, last], [1])


def test_an_app_that_only_sends_the_index_drops_what_was_queued_when_it_goes_round(
    client: TestClient, a: Browser
) -> None:
    first, queued, last = make_tracks(client, 3)
    started = a.play([first, queued, last], 2, queued=[1], repeat="all")
    back = a.patch(index=1, position_ms=0).json()
    assert back["queue_revision"] == started["queue_revision"]
    a.patch(index=2, position_ms=0)
    before = a.session()
    session = a.patch(index=0, position_ms=0, automatic=True).json()
    assert (session["track_id"], session["index"]) == (first, 0)
    # The extra revision tells the app to load the queue.
    assert session["revision"] == session["queue_revision"] == before["revision"] + 2
    assert queue_of(a) == ([first, last], [])


def test_a_queue_without_marks_comes_from_the_context(client: TestClient, a: Browser) -> None:
    tracks = make_tracks(client, 3)
    a.play(tracks, queued=[1, 7])
    assert queue_of(a) == (tracks, [1])
    a.patch(queue=tracks[:2], index=0)
    assert queue_of(a) == (tracks[:2], [])


def test_sessions_are_per_user(
    client: TestClient, client_factory: Factory, player: Player, a: Browser
) -> None:
    bob = Browser(player, client_factory("bob"), "bob", "a")
    a.play(make_tracks(client, 1))
    assert bob.session()["revision"] == 0
    assert [event.data["player"]["revision"] for event in drain(bob.events) if event.type == "sync"] == [0]


def test_admin_gets_no_player_events_of_other_users(client: TestClient, player: Player, a: Browser) -> None:
    admin = player.bus.subscribe(4711, is_admin=True, client_id="admin")
    a.play(make_tracks(client, 1))
    a.http.put("/api/player/volume", json={"volume": 0.3})
    player.hub.leave(a.user_id, "a")
    assert drain(admin) == []


# --- remote control -----------------------------------------------------------------------------------


def test_other_clients_control_the_active_target(client: TestClient, a: Browser, b: Browser) -> None:
    tracks = make_tracks(client, 3)
    a.play(tracks[:1])
    drain(a.events)
    session = b.play(tracks[1:])
    assert session["active"]["id"] == "a"
    [event] = drain(a.events)
    assert event.data["track_id"] == tracks[1]
    assert b.patch(is_playing=False).json()["active"]["id"] == "a"


def test_automatic_changes_only_from_the_active_client(client: TestClient, a: Browser, b: Browser) -> None:
    a.play(make_tracks(client, 2))
    denied = b.patch(automatic=True, index=1)
    assert denied.status_code == 409
    assert code(denied) == "not_active"
    assert a.patch(automatic=True, index=1).status_code == 200


def test_volume_belongs_to_the_active_target(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    missing = b.http.put("/api/player/volume", json={"volume": 0.4})
    assert (missing.status_code, code(missing)) == (409, "no_active_device")
    a.play(make_tracks(client, 1))
    drain(a.events)
    assert b.http.put("/api/player/volume", json={"volume": 0.4}).status_code == 204
    session = b.session()
    assert [(e.type, e.data) for e in drain(a.events)] == [
        ("player_volume", {"volume": 0.4, "seq": session["seq"]})
    ]
    assert session["active"]["volume"] == 0.4

    drain(b.events)
    a.report(0, volume=0.7)
    assert [(e.type, e.data["volume"]) for e in drain(b.events)] == [("player_volume", 0.7)]
    assert drain(a.events) == []


def test_volume_of_an_iphone_cannot_be_set(client: TestClient, player: Player, alice: TestClient) -> None:
    phone = Browser(player, alice, "alice", "phone", volume=None)
    phone.play(make_tracks(client, 1))
    response = phone.http.put("/api/player/volume", json={"volume": 0.4})
    assert (response.status_code, code(response)) == (409, "volume_not_supported")


# --- progress -----------------------------------------------------------------------------------------


def test_progress_corrects_the_position(client: TestClient, player: Player, a: Browser, b: Browser) -> None:
    a.play(make_tracks(client, 1))
    drain(b.events)
    player.clock.now += 10
    assert a.report(9000).json()["position_ms"] == 9000
    assert drain(b.events) == []
    player.clock.now += 10
    a.report(12000)
    [event] = drain(b.events)
    assert event.data["position_ms"] == 12000


def test_progress_from_before_a_seek_does_not_undo_it(client: TestClient, a: Browser, b: Browser) -> None:
    session = a.play(make_tracks(client, 1))
    b.patch(position_ms=60000)
    late = a.report(5000, revision=session["position_revision"])
    assert late.status_code == 200
    assert late.json()["position_ms"] == 60000


def test_progress_needs_the_active_client(client: TestClient, a: Browser, b: Browser) -> None:
    a.play(make_tracks(client, 1))
    response = b.report(1000)
    assert (response.status_code, code(response)) == (409, "not_active")


# --- transfer -----------------------------------------------------------------------------------------


def test_transfer_keeps_position_and_playing(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    first = a.play(make_tracks(client, 1))
    player.clock.now += 30
    drain(a.events)
    session = b.transfer("client", "b").json()
    assert session["active"]["id"] == "b"
    assert session["is_playing"] is True
    assert session["position_ms"] == 30000
    assert session["position_revision"] > first["position_revision"]
    [event] = drain(a.events)
    assert event.data["active"]["id"] == "b"


def test_transfer_of_paused_music_stays_paused(client: TestClient, a: Browser, b: Browser) -> None:
    a.play(make_tracks(client, 1))
    a.patch(is_playing=False)
    session = b.transfer("client", "b").json()
    assert session["active"]["id"] == "b"
    assert session["is_playing"] is False


def test_transfer_errors(client: TestClient, client_factory: Factory, player: Player, a: Browser) -> None:
    Browser(player, client_factory("bob"), "bob", "bobs")
    for kind, target in [("client", "nobody"), ("client", "bobs"), ("output", "1"), ("output", "x")]:
        response = a.transfer(kind, target)
        assert (response.status_code, code(response)) == (404, "device_not_found")


def test_transfer_to_an_offline_client(client: TestClient, player: Player, a: Browser, b: Browser) -> None:
    b.play(make_tracks(client, 1))
    b.patch(is_playing=False)
    b.report(0)
    a.transfer("client", "a")
    b.disconnect()
    player.clock.now += 46
    response = a.transfer("client", "b")
    assert (response.status_code, code(response)) == (409, "device_offline")


# --- lost and released --------------------------------------------------------------------------------


def test_closing_the_active_page_pauses(client: TestClient, player: Player, a: Browser, b: Browser) -> None:
    a.play(make_tracks(client, 1))
    a.report(20000)
    player.clock.now += 5
    drain(b.events)
    assert a.http.post("/api/player/leave", json={"client_id": "a"}).status_code == 204
    session = next(event for event in drain(b.events) if event.type == "player").data
    assert session["active"] is None
    assert session["is_playing"] is False
    assert session["position_ms"] == 20000
    assert (session["notice"], session["notice_name"]) == ("target_lost", "Browser a")
    again = b.patch(is_playing=True).json()
    assert again["active"]["id"] == "b"
    assert again["notice"] is None


def test_leave_accepts_unknown_ids(a: Browser) -> None:
    assert a.http.post("/api/player/leave", json={"client_id": "nobody"}).status_code == 204


def test_a_silent_playing_target_is_lost_after_45_s(client: TestClient, player: Player, a: Browser) -> None:
    a.play(make_tracks(client, 1))
    player.advance(10)
    a.report(10000)
    player.advance(45)
    assert a.session()["is_playing"] is True
    player.advance(5)
    session = a.session()
    assert session["active"] is None
    assert session["is_playing"] is False
    assert session["position_ms"] == 10000


def test_reports_keep_a_target_without_event_stream(client: TestClient, player: Player, a: Browser) -> None:
    a.play(make_tracks(client, 1))
    a.disconnect()
    for step in range(1, 10):
        player.advance(10)
        assert a.report(step * 10000).status_code == 200
    assert a.session()["active"]["id"] == "a"


def test_a_paused_target_is_lost_when_offline(client: TestClient, player: Player, a: Browser) -> None:
    a.play(make_tracks(client, 1))
    revision = a.patch(is_playing=False).json()["revision"]
    a.disconnect()
    player.advance(44)
    assert a.session()["active"] is not None
    player.advance(6)
    session = a.session()
    assert session["active"] is None
    # The revision stays, so changes made offline can still be sent.
    assert session["revision"] == revision


def test_a_paused_target_is_released_after_10_minutes(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    a.play(make_tracks(client, 1))
    a.patch(is_playing=False)
    player.advance(595)
    assert a.session()["active"]["id"] == "a"
    player.advance(5)
    session = a.session()
    assert session["active"] is None
    assert session["notice"] is None
    assert b.patch(is_playing=True).json()["active"]["id"] == "b"


# --- claim, blocked, restart --------------------------------------------------------------------------


def claim(browser: Browser, queue: list[int], age_ms: int, position_ms: int = 5000) -> dict[str, Any]:
    response = browser.http.post(
        "/api/player/claim",
        json={
            "client_id": browser.id,
            "action_age_ms": age_ms,
            "is_playing": True,
            "position_ms": position_ms,
            "state": {
                "queue": queue,
                "original_queue": None,
                "index": 0,
                "context": {"type": "tracks", "id": None},
                "shuffle": False,
                "repeat": "off",
            },
        },
    )
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def test_claim_without_an_active_target(client: TestClient, a: Browser) -> None:
    tracks = make_tracks(client, 2)
    session = claim(a, tracks, 600_000)
    assert session["active"]["id"] == "a"
    assert session["is_playing"] is True
    assert session["position_ms"] == 5000


def test_the_most_recent_action_wins_a_claim(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    tracks = make_tracks(client, 2)
    b.play(tracks[:1])
    player.clock.now += 20
    assert claim(a, tracks, 30_000)["active"]["id"] == "b"
    drain(b.events)
    assert claim(a, tracks, 10_000)["active"]["id"] == "a"
    [event] = drain(b.events)
    assert event.data["active"]["id"] == "a"


def test_blocked_pauses_with_a_notice(client: TestClient, player: Player, a: Browser, b: Browser) -> None:
    a.play(make_tracks(client, 1))
    a.report(15000)
    b.transfer("client", "b")
    player.clock.now += 1
    session = b.http.post("/api/player/blocked", json={"client_id": "b"}).json()
    assert session["is_playing"] is False
    assert session["position_ms"] == 15000
    assert (session["notice"], session["notice_name"]) == ("play_blocked", "Browser b")
    assert session["active"]["id"] == "b"
    denied = a.http.post("/api/player/blocked", json={"client_id": "a"})
    assert (denied.status_code, code(denied)) == (409, "not_active")


def restart(player: Player) -> PlayerHub:
    """A fresh hub on the same database, like after a restart of the server."""
    hub = PlayerHub(player.hub.session_factory, player.bus, player.bridge_bus)
    hub.clock = player.clock
    hub.start()
    return hub


def test_after_a_restart_the_session_is_paused_with_the_same_revision(
    client: TestClient, player: Player, a: Browser
) -> None:
    session = a.play(make_tracks(client, 2))
    player.clock.now += 10
    a.report(10000)
    restored = restart(player).get(a.user_id)
    assert restored["active"] is None
    assert restored["is_playing"] is False
    assert restored["revision"] == session["revision"]
    assert restored["queue_revision"] == session["queue_revision"]
    assert restored["position_ms"] == 10000


def test_state_of_the_old_api_is_still_read(client: TestClient, player: Player, a: Browser) -> None:
    tracks = make_tracks(client, 2)
    with db_session(client) as db:
        db.merge(
            PlayerState(
                user_id=a.user_id,
                state={
                    "queue": [tracks[0], 999, tracks[1]],
                    "original_queue": None,
                    "index": 2,
                    "position_ms": 1234,
                    "context": {"type": "tracks", "id": None},
                    "shuffle": False,
                    "repeat": "all",
                    "volume": 0.5,
                },
                updated_at=utcnow(),
            )
        )
        db.commit()
    session = restart(player).get(a.user_id)
    assert session["track_id"] == tracks[1]
    assert session["index"] == 1
    assert session["position_ms"] == 1234
    assert session["repeat"] == "all"


# --- devices ------------------------------------------------------------------------------------------


def test_devices_list_one_entry_per_browser(client: TestClient, player: Player, alice: TestClient) -> None:
    Browser(player, alice, "alice", "tab1", device_id="pc", name="Chrome on Linux")
    player.clock.now += 1
    tab2 = Browser(player, alice, "alice", "tab2", device_id="pc", name="Chrome on Linux")
    Browser(player, alice, "alice", "phone", name="iPhone")
    devices = alice.get("/api/devices").json()
    assert [(d["id"], d["name"], d["active"]) for d in devices] == [
        ("tab2", "Chrome on Linux", False),
        ("phone", "iPhone", False),
    ]
    tab2.play(make_tracks(client, 1))
    player.clock.now += 1
    Browser(player, alice, "alice", "tab3", device_id="pc", name="Chrome on Linux")
    assert [(d["id"], d["active"]) for d in alice.get("/api/devices").json()] == [
        ("tab2", True),
        ("phone", False),
    ]


def test_devices_event_when_a_device_comes_goes_or_is_renamed(
    player: Player, alice: TestClient, a: Browser
) -> None:
    def topics() -> list[str]:
        return [event.data["topic"] for event in drain(a.events) if event.type == "changed"]

    topics()
    b = Browser(player, alice, "alice", "b")
    assert topics() == ["devices"]
    b.disconnect()
    player.advance(9)
    assert topics() == []
    player.advance(2)
    assert topics() == ["devices"]
    renamed = replace(a.registration, name="Desk")
    player.hub.connect(a.user_id, registration=renamed)
    assert topics() == ["devices"]


def test_connecting_gets_the_complete_state_first(
    client: TestClient, player: Player, alice: TestClient, a: Browser
) -> None:
    a.play(make_tracks(client, 1))
    drain(a.events)
    b = Browser(player, alice, "alice", "b")
    first = drain(b.events)[0]
    assert first.type == "sync"
    assert first.data["epoch"] == player.hub.epoch
    assert first.data["stream_id"] == b.events.id
    assert first.data["player"] == b.session()
    assert first.data["player"]["active"]["id"] == "a"
    assert [(d["id"], d["online"]) for d in first.data["devices"]] == [("a", True), ("b", True)]
    assert first.data["versions"]["devices"] == 2
    assert [event.type for event in drain(a.events)] == ["changed"]


# --- presence -----------------------------------------------------------------------------------------


def devices(browser: Browser) -> list[tuple[str, bool]]:
    return [(d["id"], d["online"]) for d in browser.http.get("/api/devices").json()]


def test_a_device_that_does_not_answer_is_offline_although_connected(
    player: Player, alice: TestClient, a: Browser, b: Browser
) -> None:
    b.answers = False
    player.advance(45)
    assert devices(a) == [("a", True), ("b", True)]
    player.advance(5)
    assert devices(a) == [("a", True), ("device-b", False)]
    offline = a.http.get("/api/devices").json()[1]
    assert offline["name"] == "Browser b"
    seen = datetime.fromisoformat(offline["last_seen_at"].removesuffix("Z"))
    assert 48 <= (utcnow() - seen).total_seconds() <= 53
    # It wakes up: its stream was closed, so it connects again.
    with pytest.raises(AppError, match="closed"):
        b.alive()
    b.connect()
    assert devices(a) == [("a", True), ("b", True)]


def test_a_silent_phone_stays_in_the_list_for_10_minutes(
    client: TestClient, player: Player, a: Browser
) -> None:
    phone = Browser(player, a.http, "alice", "phone", kind="phone")
    a.play(make_tracks(client, 1))
    phone.disconnect()
    player.advance(595)
    assert devices(a) == [("a", True), ("phone", True)]
    # It is not lost, but nobody answers there.
    response = a.transfer("client", "phone")
    assert (response.status_code, code(response)) == (409, "device_asleep")
    player.advance(10)
    assert devices(a) == [("a", True), ("device-phone", False)]


def sleep(browser: Browser) -> None:
    """What the iOS app does before the system stops it."""
    browser.disconnect()
    body = {"client_id": browser.id, "sleeping": True}
    assert browser.http.post("/api/player/leave", json=body).status_code == 204


def test_a_phone_that_goes_to_sleep_gives_the_music_up_quietly(
    client: TestClient, player: Player, a: Browser
) -> None:
    phone = Browser(player, a.http, "alice", "phone", kind="phone")
    phone.play(make_tracks(client, 1))
    phone.patch(is_playing=False)
    sleep(phone)
    session = a.session()
    assert (session["active"], session["notice"]) == (None, None)
    assert devices(a) == [("a", True), ("phone", True)]
    assert code(a.transfer("client", "phone")) == "device_asleep"
    player.advance(300)
    phone.connect()
    assert a.transfer("client", "phone").json()["pending"]["id"] == "phone"


def test_a_phone_that_is_closed_is_offline_at_once(player: Player, a: Browser) -> None:
    phone = Browser(player, a.http, "alice", "phone", kind="phone")
    sleep(phone)
    a.http.post("/api/player/leave", json={"client_id": "phone"})
    assert devices(a) == [("a", True), ("device-phone", False)]


def test_a_device_whose_stream_is_not_open_yet_can_take_the_music(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    a.play(make_tracks(client, 1))
    b.http.post("/api/player/leave", json={"client_id": "b"})
    assert b.transfer("client", "b").json()["active"]["id"] == "b"


def test_an_awake_page_of_a_phone_is_listed_before_a_sleeping_one(player: Player, a: Browser) -> None:
    first = Browser(player, a.http, "alice", "first", device_id="phone", kind="phone")
    player.advance(1)
    second = Browser(player, a.http, "alice", "second", device_id="phone", kind="phone")
    assert first.answers
    assert devices(a) == [("a", True), ("second", True)]
    sleep(second)
    assert devices(a) == [("a", True), ("first", True)]


def test_a_short_interruption_is_not_visible(player: Player, a: Browser, b: Browser) -> None:
    b.disconnect()
    player.advance(8)
    b.connect()
    drain(a.events)
    player.advance(5)
    assert devices(a) == [("a", True), ("b", True)]
    assert drain(a.events) == []


def test_alive_over_http_tells_what_is_new(client: TestClient, a: Browser, b: Browser) -> None:
    b.play(make_tracks(client, 1))
    answer = a.http.post("/api/events/alive", json={"stream_id": a.events.id})
    assert answer.status_code == 200
    session = a.session()
    assert answer.json()["epoch"] == session["epoch"]
    assert answer.json()["seq"] == session["seq"] > 0
    assert answer.json()["versions"]["devices"] == 2
    gone = a.http.post("/api/events/alive", json={"stream_id": "nope"})
    assert (gone.status_code, code(gone)) == (410, "stream_gone")


def test_seq_grows_when_only_the_target_changes(client: TestClient, a: Browser, b: Browser) -> None:
    a.play(make_tracks(client, 1))
    before = a.patch(is_playing=False).json()
    a.http.post("/api/player/leave", json={"client_id": "a"})
    after = b.session()
    assert after["revision"] == before["revision"]
    assert after["seq"] > before["seq"]


def test_a_report_within_the_tolerance_needs_no_repair(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    session = a.play(make_tracks(client, 1))
    player.clock.now += 10
    assert a.report(9500).json()["seq"] == session["seq"]


def test_offline_devices_can_be_removed(player: Player, a: Browser, b: Browser) -> None:
    online = a.http.delete("/api/devices/device-b")
    assert (online.status_code, code(online)) == (409, "device_online")
    b.disconnect()
    player.advance(11)
    assert a.http.delete("/api/devices/device-b").status_code == 204
    assert devices(a) == [("a", True)]
    missing = a.http.delete("/api/devices/device-b")
    assert (missing.status_code, code(missing)) == (404, "device_not_found")


def test_logging_out_removes_the_device_and_ends_the_stream(
    player: Player, client_factory: Factory, a: Browser
) -> None:
    other = TestClient(a.http.app, headers=dict(a.http.headers))
    other.post("/api/auth/login", json={"username": "alice", "password": "password123"})
    phone = Browser(player, other, "alice", "phone")
    assert other.post("/api/auth/logout", headers={"X-Client-Id": "phone"}).status_code == 204
    assert drain(phone.events)[-1].type == "_close"
    assert devices(a) == [("a", True)]


def test_devices_are_forgotten_after_30_days(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    b.disconnect()
    player.advance(11)
    with db_session(client) as db:
        for row in db.scalars(select(Device)):
            row.last_seen_at = utcnow() - timedelta(days=31)
        db.commit()
        assert player.hub.delete_old_devices(db, utcnow() - timedelta(days=30)) == 1
    assert devices(a) == [("a", True)]


# --- transfer with confirmation -----------------------------------------------------------------------


def request_transfer(player: Player, a: Browser, b: Browser) -> str:
    """`a` plays and moves the music to `b`."""
    drain(b.events)
    session = a.transfer("client", "b").json()
    assert session["active"]["id"] == "a"
    assert session["pending"]["id"] == "b"
    [request] = [event for event in drain(b.events) if event.type == "transfer_request"]
    assert all(event.type != "transfer_request" for event in drain(a.events))
    return str(request.data["transfer_id"])


def test_another_device_takes_over_after_it_accepted(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    a.play(make_tracks(client, 1))
    player.clock.now += 30
    transfer_id = request_transfer(player, a, b)
    player.clock.now += 1
    session = b.http.post(f"/api/player/transfer/{transfer_id}/accept").json()
    assert (session["active"]["id"], session["pending"]) == ("b", None)
    assert (session["is_playing"], session["position_ms"]) == (True, 31000)
    assert drain(a.events)[-1].data["active"]["id"] == "b"
    late = b.http.post(f"/api/player/transfer/{transfer_id}/accept")
    assert (late.status_code, code(late)) == (404, "transfer_not_found")


def test_a_device_that_does_not_accept_leaves_the_music_alone(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    before = a.play(make_tracks(client, 1))
    request_transfer(player, a, b)
    player.advance(4)
    assert a.session()["pending"] is not None
    player.advance(1)
    session = a.session()
    assert (session["active"]["id"], session["pending"], session["is_playing"]) == ("a", None, True)
    assert (session["notice"], session["notice_name"]) == ("transfer_failed", "Browser b")
    assert session["position_revision"] == before["position_revision"]
    assert session["position_ms"] == 5000


def test_a_device_that_closes_fails_the_transfer_at_once(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    a.play(make_tracks(client, 1))
    request_transfer(player, a, b)
    b.http.post("/api/player/leave", json={"client_id": "b"})
    assert a.session()["notice"] == "transfer_failed"


def test_choosing_the_active_device_again_cancels_the_transfer(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    a.play(make_tracks(client, 1))
    transfer_id = request_transfer(player, a, b)
    assert a.transfer("client", "a").json()["pending"] is None
    assert b.http.post(f"/api/player/transfer/{transfer_id}/accept").status_code == 404


def test_a_known_device_that_is_offline_cannot_take_over(
    client: TestClient, player: Player, a: Browser, b: Browser
) -> None:
    b.disconnect()
    player.advance(11)
    response = a.transfer("client", "device-b")
    assert (response.status_code, code(response)) == (409, "device_offline")


# --- deleted tracks -----------------------------------------------------------------------------------


def test_deleting_the_current_track_goes_on_with_the_next(admin_client: TestClient, player: Player) -> None:
    admin = Browser(player, admin_client, "admin", "a")
    tracks = make_tracks(admin_client, 3)
    admin.play(tracks, 1)
    drain(admin.events)
    assert admin_client.delete(f"/api/tracks/{tracks[1]}").status_code == 204
    session = admin.session()
    assert session["track_id"] == tracks[2]
    assert session["index"] == 1
    assert session["is_playing"] is True
    assert "player" in [event.type for event in drain(admin.events)]
    admin_client.delete(f"/api/tracks/{tracks[2]}")
    session = admin.session()
    assert session["track_id"] == tracks[0]
    assert session["is_playing"] is False


def test_without_tracks() -> None:
    assert without_tracks([1, 2, 3], 2, "off", {1}) == ([2, 3], 1, "kept")
    assert without_tracks([1, 2, 3], 1, "off", {2}) == ([1, 3], 1, "next")
    assert without_tracks([1, 2, 3], 2, "off", {3}) == ([1, 2], 1, "end")
    assert without_tracks([1, 2, 3], 2, "all", {3}) == ([1, 2], 0, "next")
    assert without_tracks([1], 0, "all", {1}) == ([], -1, "end")
    assert without_tracks([1, 2], -1, "off", {1}) == ([2], -1, "kept")
