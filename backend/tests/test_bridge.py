"""Bridges and outputs: account rules, protocol, playback without browsers."""

from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from homejam.models import Output, PlayHistory, User, UserOutput, utcnow
from homejam.outputs import BridgeConnection
from homejam.player import PlayerHub
from tests.helpers import create_track, db_session
from tests.player_helpers import Browser, Player, drain, make_tracks, set_status

Factory = Callable[..., TestClient]


def code(response: Any) -> str:
    return str(response.json()["error"]["code"])


class FakeBridge:
    """A bridge without network: registers like its event stream does and collects commands."""

    def __init__(self, player: Player, owner: TestClient, name: str = "Home") -> None:
        self.player = player
        created = owner.post("/api/bridges", json={"name": name})
        assert created.status_code == 201
        self.id: int = created.json()["id"]
        self.token: str = created.json()["token"]
        self.http = TestClient(player.http.app, headers={"Authorization": f"Bearer {self.token}"})
        self.subscriber = player.bridge_bus.subscribe(self.id, is_admin=False)
        self.connection: BridgeConnection | None = None

    def connect(self) -> None:
        self.connection = self.player.hub.outputs.connect(self.id)

    def disconnect(self) -> None:
        assert self.connection is not None
        self.player.hub.outputs.disconnect(self.connection)
        drain(self.subscriber)

    def outputs(self, *outputs: dict[str, Any]) -> None:
        assert self.http.put("/api/bridge/outputs", json=list(outputs)).status_code == 204

    def commands(self) -> list[dict[str, Any]]:
        return [event.data for event in drain(self.subscriber) if event.type == "command"]

    def report(self, play_id: str | None, status: str, position_ms: int = 0, **values: Any) -> None:
        body = {"external_id": "kitchen", "play_id": play_id, "status": status, "position_ms": position_ms}
        response = self.http.post("/api/bridge/report", json=body | values)
        assert response.status_code == 204, response.text


def output(external_id: str = "kitchen", kind: str = "sonos", **values: Any) -> dict[str, Any]:
    return {"external_id": external_id, "kind": kind, "name": external_id.title(), "volume": 0.5} | values


@pytest.fixture
def player(client: TestClient) -> Player:
    return Player(client)


@pytest.fixture
def alice(client_factory: Factory, player: Player) -> TestClient:
    return client_factory("alice")


@pytest.fixture
def bridge(player: Player, alice: TestClient) -> FakeBridge:
    bridge = FakeBridge(player, alice)
    bridge.connect()
    bridge.outputs(output())
    return bridge


@pytest.fixture
def a(player: Player, alice: TestClient) -> Browser:
    return Browser(player, alice, "alice", "a")


def add_kitchen(http: TestClient) -> str:
    [kitchen] = [o for o in http.get("/api/outputs").json() if o["name"] == "Kitchen"]
    assert http.put(f"/api/outputs/{kitchen['id']}/added").status_code == 204
    return str(kitchen["id"])


def start(bridge: FakeBridge, browser: Browser, queue: list[int], **changes: Any) -> str:
    """Play `queue` on the kitchen speaker; returns the play id once the speaker confirmed it."""
    kitchen = add_kitchen(browser.http)
    assert browser.transfer("output", kitchen).status_code == 200
    browser.play(queue, **changes)
    load = bridge.commands()[-1]
    assert load["action"] == "load"
    bridge.report(load["play_id"], "playing", 0)
    return str(load["play_id"])


# --- bridges and accounts ------------------------------------------------------------------------------


def test_bridge_crud(player: Player, alice: TestClient, client_factory: Factory) -> None:
    bob = client_factory("bob")
    created = alice.post("/api/bridges", json={"name": "  Home "})
    assert created.status_code == 201
    body = created.json()
    assert body["name"] == "Home"
    assert body["token"].startswith("bb_")
    assert (body["shared"], body["online"], body["last_seen_at"]) == (True, False, None)
    listed = alice.get("/api/bridges").json()
    assert [bridge["id"] for bridge in listed] == [body["id"]]
    assert "token" not in listed[0]
    assert bob.get("/api/bridges").json() == []

    url = f"/api/bridges/{body['id']}"
    assert alice.patch(url, json={"name": "Flat"}).json()["name"] == "Flat"
    assert alice.patch(url, json={"name": " "}).status_code == 422
    assert alice.patch(url, json={"shared": None}).status_code == 422
    for response in (bob.patch(url, json={"name": "x"}), bob.delete(url)):
        assert (response.status_code, code(response)) == (404, "bridge_not_found")
    assert alice.delete(url).status_code == 204
    assert alice.get("/api/bridges").json() == []


def test_bridge_protocol_only_accepts_the_token(player: Player, alice: TestClient) -> None:
    bridge = FakeBridge(player, alice)
    for http in (alice, TestClient(player.http.app, headers={"Authorization": "Bearer bb_wrong"})):
        for response in (
            http.put("/api/bridge/outputs", json=[]),
            http.get("/api/bridge/events"),
            http.get("/api/bridge/tracks/1/stream"),
        ):
            assert (response.status_code, code(response)) == (401, "invalid_bridge_token")
    # No Origin header, and the token opens nothing else.
    assert bridge.http.put("/api/bridge/outputs", json=[]).status_code == 204
    assert bridge.http.get("/api/tracks").status_code == 401


def test_bridge_loads_audio_and_covers(client: TestClient, player: Player, alice: TestClient) -> None:
    bridge = FakeBridge(player, alice)
    with db_session(client) as db:
        track = create_track(db, player.http.app.state.settings, "abcdefghijk")  # type: ignore[attr-defined]
    part = bridge.http.get(f"/api/bridge/tracks/{track.id}/stream", headers={"Range": "bytes=0-9"})
    assert part.status_code == 206
    assert part.headers["content-type"] == "audio/mp4"
    assert len(part.content) == 10
    assert bridge.http.get("/api/bridge/covers/abcdefghijk").status_code == 200

    alice.delete(f"/api/bridges/{bridge.id}")
    assert bridge.http.get(f"/api/bridge/tracks/{track.id}/stream").status_code == 401
    assert bridge.http.put("/api/bridge/outputs", json=[]).status_code == 401


def test_speakers_are_only_devices_after_adding_them(
    alice: TestClient, client_factory: Factory, bridge: FakeBridge
) -> None:
    bob = client_factory("bob")
    [kitchen] = bob.get("/api/outputs").json()
    assert kitchen == {
        "id": kitchen["id"],
        "bridge": {"id": bridge.id, "name": "Home"},
        "kind": "sonos",
        "name": "Kitchen",
        "model": None,
        "is_group": False,
        "online": True,
        "added": False,
    }
    assert bob.get("/api/devices").json() == []
    add_kitchen(bob)
    [device] = bob.get("/api/devices").json()
    assert device == {
        "kind": "output",
        "id": str(kitchen["id"]),
        "device_id": None,
        "name": "Kitchen",
        "type": "sonos",
        "volume": 0.5,
        "online": True,
        "active": False,
        "is_group": False,
        "last_seen_at": None,
        "party": True,
    }
    assert alice.get("/api/devices").json() == []
    assert bob.delete(f"/api/outputs/{kitchen['id']}/added").status_code == 204
    assert bob.get("/api/devices").json() == []
    assert code(bob.put("/api/outputs/99/added")) == "output_not_found"


def test_local_output_is_added_to_the_owner_once(alice: TestClient, bridge: FakeBridge) -> None:
    bridge.outputs(output(), output("stereo", "local"))
    [device] = alice.get("/api/devices").json()
    assert (device["name"], device["type"]) == ("Stereo", "player")
    alice.delete(f"/api/outputs/{device['id']}/added")
    bridge.outputs(output(), output("stereo", "local"))
    assert alice.get("/api/devices").json() == []


def test_unsharing_removes_speakers_from_other_accounts(
    client: TestClient, player: Player, alice: TestClient, client_factory: Factory, bridge: FakeBridge
) -> None:
    bob = Browser(player, client_factory("bob"), "bob", "bob")
    add_kitchen(alice)
    start(bridge, bob, make_tracks(client, 1))
    assert alice.patch(f"/api/bridges/{bridge.id}", json={"shared": False}).json()["shared"] is False
    assert bob.http.get("/api/outputs").json() == []
    assert [d["kind"] for d in bob.http.get("/api/devices").json()] == ["client"]
    session = bob.session()
    assert (session["active"], session["is_playing"]) == (None, False)
    assert [command["action"] for command in bridge.commands()] == ["stop"]
    assert [d["name"] for d in alice.get("/api/devices").json()] == ["Kitchen"]


def test_outputs_missing_in_the_list_are_offline(alice: TestClient, bridge: FakeBridge, a: Browser) -> None:
    kitchen = add_kitchen(alice)
    bridge.outputs()
    assert alice.get("/api/outputs").json()[0]["online"] is False
    response = a.transfer("output", kitchen)
    assert (response.status_code, code(response)) == (409, "device_offline")


# --- playback ------------------------------------------------------------------------------------------


def test_transfer_to_a_speaker_loads_at_the_position(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    tracks = make_tracks(client, 2, gain_db=-4.0)
    a.play(tracks)
    a.report(30000)
    session = a.transfer("output", add_kitchen(a.http)).json()
    assert session["active"]["type"] == "sonos"
    assert session["is_playing"] is True
    [load] = bridge.commands()
    assert load["action"] == "load"
    assert load["external_id"] == "kitchen"
    assert load["position_ms"] == 30000
    assert load["track"] == {
        "id": tracks[0],
        "youtube_id": "pl000000000",
        "title": "Song 0",
        "artist": "Artist",
        "album": None,
        "duration_ms": 200000,
        "gain_db": None,
    }
    back = a.transfer("client", "a").json()
    assert back["active"]["id"] == "a"
    [stop] = bridge.commands()
    assert (stop["action"], stop["play_id"]) == ("stop", load["play_id"])


@pytest.mark.parametrize("kind", ["local", "snapcast"])
def test_outputs_decoded_by_the_bridge_get_the_gain(
    client: TestClient, bridge: FakeBridge, a: Browser, kind: str
) -> None:
    bridge.outputs(output("stereo", kind))
    [found] = [o for o in a.http.get("/api/outputs").json() if o["kind"] == kind]
    a.http.put(f"/api/outputs/{found['id']}/added")
    [stereo] = [d for d in a.http.get("/api/devices").json() if d["kind"] == "output"]
    a.transfer("output", stereo["id"])
    tracks = make_tracks(client, 1, gain_db=-4.0)
    a.play(tracks)
    assert bridge.commands()[-1]["track"]["gain_db"] == -4.0
    a.http.patch("/api/me", json={"normalize_volume": False})
    a.play(tracks)
    a.patch(is_playing=False)
    a.transfer("client", "a")
    bridge.commands()
    a.transfer("output", stereo["id"])
    a.patch(is_playing=True)
    assert bridge.commands()[-1]["track"]["gain_db"] is None


def test_paused_music_is_only_loaded_when_it_plays(
    client: TestClient, bridge: FakeBridge, a: Browser
) -> None:
    a.play(make_tracks(client, 1))
    a.patch(is_playing=False)
    a.transfer("output", add_kitchen(a.http))
    assert bridge.commands() == []
    a.patch(is_playing=True)
    assert [command["action"] for command in bridge.commands()] == ["load"]


def test_controls_become_commands(client: TestClient, bridge: FakeBridge, a: Browser) -> None:
    play_id = start(bridge, a, make_tracks(client, 3))
    a.patch(is_playing=False)
    a.patch(is_playing=True)
    a.patch(position_ms=90000)
    a.http.put("/api/player/volume", json={"volume": 0.2})
    a.patch(shuffle=True)
    commands = bridge.commands()
    assert [command["action"] for command in commands] == ["pause", "play", "seek", "volume"]
    assert {command["play_id"] for command in commands} == {play_id}
    assert commands[2]["position_ms"] == 90000
    assert commands[3]["volume"] == 0.2
    a.patch(index=1)
    [load] = bridge.commands()
    assert load["action"] == "load"
    assert load["play_id"] != play_id


def test_a_whole_queue_plays_without_browsers(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    tracks = make_tracks(client, 4)
    set_status(client, tracks[1], "failed")
    play_id = start(bridge, a, tracks)
    a.http.post("/api/player/leave", json={"client_id": "a"})
    heard = [tracks[0]]
    for _ in range(3):
        bridge.report(play_id, "ended")
        commands = bridge.commands()
        if not commands:
            break
        play_id = commands[-1]["play_id"]
        heard.append(commands[-1]["track"]["id"])
        bridge.report(play_id, "playing", 500)
    assert heard == [tracks[0], tracks[2], tracks[3]]
    session = a.session()
    assert (session["is_playing"], session["position_ms"]) == (False, 0)
    assert session["active"]["name"] == "Kitchen"
    a.patch(is_playing=True)
    assert bridge.commands()[-1]["track"]["id"] == tracks[3]


@pytest.mark.parametrize(("repeat", "index", "expected"), [("one", 0, 0), ("all", 1, 0), ("off", 0, 1)])
def test_repeat_modes(
    client: TestClient, bridge: FakeBridge, a: Browser, repeat: str, index: int, expected: int
) -> None:
    tracks = make_tracks(client, 2)
    play_id = start(bridge, a, tracks, index=index, repeat=repeat)
    bridge.report(play_id, "ended")
    assert bridge.commands()[-1]["track"]["id"] == tracks[expected]


def test_a_speaker_plays_what_is_queued_only_once(client: TestClient, bridge: FakeBridge, a: Browser) -> None:
    first, queued, last = make_tracks(client, 3)
    play_id = start(bridge, a, [first, queued, last], index=2, queued=[1], repeat="all")
    bridge.report(play_id, "ended")
    assert (a.session()["index"], a.session()["track_id"]) == (0, first)
    answer = a.http.get("/api/player/queue").json()
    assert (answer["queue"], answer["queued"]) == ([first, last], [])
    assert answer["queue_revision"] == a.session()["queue_revision"]


def test_an_old_ended_does_not_skip(client: TestClient, bridge: FakeBridge, a: Browser) -> None:
    tracks = make_tracks(client, 3)
    play_id = start(bridge, a, tracks)
    a.patch(index=1)
    bridge.commands()
    bridge.report(play_id, "ended")
    assert bridge.commands() == []
    assert a.session()["track_id"] == tracks[1]


def test_three_errors_in_a_row_pause(client: TestClient, bridge: FakeBridge, a: Browser) -> None:
    play_id = start(bridge, a, make_tracks(client, 5))
    for _ in range(2):
        bridge.report(play_id, "error")
        play_id = bridge.commands()[-1]["play_id"]
    bridge.report(play_id, "error")
    assert bridge.commands() == []
    session = a.session()
    assert (session["is_playing"], session["notice"]) == (False, "tracks_failed")
    assert session["index"] == 2


def test_changes_at_the_speaker_are_taken_over(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    play_id = start(bridge, a, make_tracks(client, 1))
    player.clock.now += 10
    bridge.report(play_id, "paused", 10000, volume=0.8)
    session = a.session()
    assert (session["is_playing"], session["position_ms"]) == (False, 10000)
    assert session["active"]["volume"] == 0.8
    bridge.report(play_id, "playing", 10000)
    assert a.session()["is_playing"] is True
    assert bridge.commands() == []


def test_a_report_on_its_way_does_not_undo_a_command(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    play_id = start(bridge, a, make_tracks(client, 1))
    player.clock.now += 10
    a.patch(is_playing=False)
    bridge.report(play_id, "playing", 10000)
    assert a.session()["is_playing"] is False
    bridge.report(play_id, "paused", 10000)
    a.patch(is_playing=True, position_ms=100000)
    bridge.report(play_id, "playing", 11000)
    assert a.session()["position_ms"] == 100000
    # Later the speaker is right.
    player.clock.now += 6
    bridge.report(play_id, "playing", 17000)
    assert a.session()["position_ms"] == 17000


def test_another_app_takes_the_speaker(client: TestClient, bridge: FakeBridge, a: Browser) -> None:
    play_id = start(bridge, a, make_tracks(client, 1))
    bridge.report(play_id, "taken_over")
    session = a.session()
    assert (session["active"], session["is_playing"]) == (None, False)
    assert (session["notice"], session["notice_name"]) == ("taken_over", "Kitchen")
    assert bridge.commands() == []


def test_another_user_takes_the_speaker(
    client: TestClient, player: Player, client_factory: Factory, bridge: FakeBridge, a: Browser
) -> None:
    tracks = make_tracks(client, 2)
    play_id = start(bridge, a, tracks)
    bob = Browser(player, client_factory("bob"), "bob", "bob")
    bob.transfer("output", add_kitchen(bob.http))
    # Choosing the speaker is not enough, only starting music takes it over.
    assert a.session()["is_playing"] is True
    bob.play(tracks[1:])
    assert [(c["action"], c["play_id"] == play_id) for c in bridge.commands()] == [
        ("stop", True),
        ("load", False),
    ]
    session = a.session()
    assert (session["active"], session["is_playing"]) == (None, False)
    assert (session["notice"], session["notice_name"]) == ("taken_over", "Kitchen")
    assert bob.session()["is_playing"] is True


def test_a_silent_speaker_is_lost(client: TestClient, player: Player, bridge: FakeBridge, a: Browser) -> None:
    play_id = start(bridge, a, make_tracks(client, 1))
    player.advance(10)
    bridge.report(play_id, "playing", 10000)
    bridge.disconnect()
    player.advance(40)
    assert a.session()["is_playing"] is True
    player.advance(10)
    session = a.session()
    assert (session["active"], session["is_playing"], session["position_ms"]) == (None, False, 10000)
    assert session["notice"] == "target_lost"


def test_a_paused_speaker_is_stopped_after_10_minutes(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    start(bridge, a, make_tracks(client, 1))
    a.patch(is_playing=False)
    bridge.commands()
    player.advance(600)
    assert a.session()["active"] is None
    assert [command["action"] for command in bridge.commands()] == ["stop"]


# --- reconnect and restart ------------------------------------------------------------------------------


def test_reconnect_sends_only_what_differs(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    play_id = start(bridge, a, make_tracks(client, 1))
    bridge.disconnect()
    player.clock.now += 10
    a.patch(is_playing=False)
    drain(bridge.subscriber)
    bridge.connect()
    bridge.report(play_id, "playing", 10000)
    assert a.session()["is_playing"] is False
    bridge.outputs(output())
    assert [(c["action"], c["play_id"]) for c in bridge.commands()] == [("pause", play_id)]

    bridge.disconnect()
    a.patch(is_playing=True, position_ms=60000)
    drain(bridge.subscriber)
    bridge.connect()
    bridge.report(play_id, "paused", 10000)
    bridge.outputs(output())
    commands = bridge.commands()
    assert [command["action"] for command in commands] == ["seek", "play"]
    assert commands[0]["position_ms"] == 60000


def test_a_restarted_bridge_gets_the_track_again(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    play_id = start(bridge, a, make_tracks(client, 1))
    player.clock.now += 10
    bridge.report(play_id, "playing", 10000)
    bridge.disconnect()
    player.clock.now += 5
    bridge.connect()
    bridge.outputs(output())
    [load] = bridge.commands()
    assert (load["action"], load["position_ms"]) == ("load", 15000)
    assert load["play_id"] != play_id


def test_music_on_a_speaker_survives_a_server_restart(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    play_id = start(bridge, a, make_tracks(client, 2))
    player.clock.now += 10
    bridge.report(play_id, "playing", 10000)

    hub = PlayerHub(player.hub.session_factory, player.bus, player.bridge_bus)
    hub.clock = player.clock
    hub.start()
    player.http.app.state.player = hub  # type: ignore[attr-defined]
    player.clock.now += 5
    hub.outputs.connect(bridge.id)
    bridge.report(play_id, "playing", 15000)
    bridge.outputs(output())
    assert bridge.commands() == []
    session = a.session()
    assert (session["is_playing"], session["position_ms"]) == (True, 15000)
    assert session["active"]["name"] == "Kitchen"
    bridge.report(play_id, "ended")
    assert [command["action"] for command in bridge.commands()] == ["load"]


# --- the next track without a gap ------------------------------------------------------------------------


def start_following(
    bridge: FakeBridge, browser: Browser, queue: list[int], **changes: Any
) -> tuple[str, dict[str, Any]]:
    """Like `start`, on a speaker that changes tracks by itself; also returns what it goes on with."""
    bridge.outputs(output(kind="snapcast", follows=True, fades=True))
    kitchen = add_kitchen(browser.http)
    assert browser.transfer("output", kitchen).status_code == 200
    browser.play(queue, **changes)
    load, following = bridge.commands()[-2:]
    assert (load["action"], following["action"]) == ("load", "next")
    assert following["play_id"] == load["play_id"]
    bridge.report(load["play_id"], "playing", 0)
    assert bridge.commands() == []
    return load["play_id"], following


def test_the_speaker_goes_on_by_itself(client: TestClient, bridge: FakeBridge, a: Browser) -> None:
    tracks = make_tracks(client, 3)
    a.http.patch("/api/me", json={"crossfade_s": 5})
    _first, following = start_following(bridge, a, tracks)
    assert (following["following"]["track"]["id"], following["fade_ms"]) == (tracks[1], 5000)
    second = following["following"]["play_id"]
    revision = a.session()["revision"]
    bridge.report(second, "playing", 300)
    state = a.session()
    assert (state["index"], state["is_playing"], state["position_ms"]) == (1, True, 300)
    assert state["revision"] == revision + 1
    [following] = bridge.commands()
    assert (following["action"], following["play_id"]) == ("next", second)
    assert following["following"]["track"]["id"] == tracks[2]
    third = following["following"]["play_id"]
    bridge.report(third, "playing", 0)
    # Nothing follows the last one, which the speaker knows without being told.
    assert bridge.commands() == []
    bridge.report(third, "ended", 200_000)
    assert (a.session()["index"], a.session()["is_playing"]) == (2, False)


def test_the_next_track_changes_with_the_queue(client: TestClient, bridge: FakeBridge, a: Browser) -> None:
    tracks = make_tracks(client, 4)
    first, following = start_following(bridge, a, tracks[:2])
    old = following["following"]["play_id"]
    a.patch(queue=[tracks[0], tracks[2], tracks[1]], index=0)
    [following] = bridge.commands()
    assert (following["play_id"], following["following"]["track"]["id"]) == (first, tracks[2])
    a.patch(queue=[tracks[0]], index=0)
    [following] = bridge.commands()
    assert following["following"] is None
    # The same track again does not overlap with itself.
    a.http.patch("/api/me", json={"crossfade_s": 5})
    a.patch(repeat="one")
    [following] = bridge.commands()
    assert (following["following"]["track"]["id"], following["fade_ms"]) == (tracks[0], 0)
    # The speaker had already begun with the first one it was told.
    a.patch(queue=[tracks[0], tracks[3]], index=0, repeat="off")
    bridge.commands()
    bridge.report(old, "playing", 0)
    load = bridge.commands()[0]
    assert (load["action"], load["track"]["id"], a.session()["index"]) == ("load", tracks[3], 1)


def test_a_track_that_gets_ready_is_the_next_one(client: TestClient, bridge: FakeBridge, a: Browser) -> None:
    tracks = make_tracks(client, 3)
    set_status(client, tracks[1], "downloading")
    first, following = start_following(bridge, a, tracks)
    assert following["following"]["track"]["id"] == tracks[2]
    set_status(client, tracks[1], "ready")
    bridge.report(first, "playing", 5000)
    [following] = bridge.commands()
    assert following["following"]["track"]["id"] == tracks[1]


def test_a_seek_while_the_speaker_goes_on(client: TestClient, bridge: FakeBridge, a: Browser) -> None:
    tracks = make_tracks(client, 2)
    first, following = start_following(bridge, a, tracks)
    a.patch(position_ms=60_000)
    assert [(command["action"], command["play_id"]) for command in bridge.commands()] == [
        ("seek", first),
        ("next", first),
    ]
    bridge.report(following["following"]["play_id"], "playing", 0)
    load = bridge.commands()[0]
    assert (load["action"], load["track"]["id"], load["position_ms"]) == ("load", tracks[0], 60_000)
    assert a.session()["index"] == 0


def test_a_pause_while_the_speaker_goes_on(client: TestClient, bridge: FakeBridge, a: Browser) -> None:
    tracks = make_tracks(client, 3)
    _first, following = start_following(bridge, a, tracks)
    second = following["following"]["play_id"]
    a.patch(is_playing=False)
    bridge.commands()
    bridge.report(second, "playing", 0)
    commands = bridge.commands()
    assert (commands[0]["action"], commands[0]["play_id"]) == ("pause", second)
    assert (a.session()["index"], a.session()["is_playing"]) == (1, False)


def test_a_speaker_that_does_not_go_on_gets_the_track(
    client: TestClient, bridge: FakeBridge, a: Browser
) -> None:
    tracks = make_tracks(client, 2)
    first, _following = start_following(bridge, a, tracks)
    bridge.report(first, "ended", 200_000)
    load = bridge.commands()[0]
    assert (load["action"], load["track"]["id"]) == ("load", tracks[1])


def test_going_on_survives_a_reconnect_and_a_server_restart(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    tracks = make_tracks(client, 3)
    _first, following = start_following(bridge, a, tracks)
    second = following["following"]["play_id"]
    bridge.disconnect()
    player.hub.sessions.clear()
    player.hub.outputs.items.clear()
    player.hub.start()
    bridge.connect()
    bridge.report(second, "playing", 1000)
    bridge.outputs(output(kind="snapcast", follows=True, fades=True))
    assert (a.session()["index"], a.session()["is_playing"]) == (1, True)
    assert all(command["action"] != "load" for command in bridge.commands())


def test_plays_on_a_speaker_that_goes_on_by_itself_count(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    tracks = make_tracks(client, 2)
    first, following = start_following(bridge, a, tracks)
    for play_id in (first, following["following"]["play_id"]):
        for step in range(8):
            bridge.report(play_id, "playing", step * 5000)
            player.clock.now += 5
    assert [track_id for track_id, _ in plays(client)] == tracks


def test_an_unknown_play_is_stopped(bridge: FakeBridge) -> None:
    bridge.report("old", "playing", 1000)
    [stop] = bridge.commands()
    assert (stop["action"], stop["play_id"]) == ("stop", "old")


def test_deleting_the_bridge_pauses_and_closes_its_stream(
    client: TestClient, bridge: FakeBridge, a: Browser
) -> None:
    start(bridge, a, make_tracks(client, 1))
    assert a.http.delete(f"/api/bridges/{bridge.id}").status_code == 204
    session = a.session()
    assert (session["active"], session["is_playing"]) == (None, False)
    assert [event.type for event in drain(bridge.subscriber)] == ["command", "_close"]
    assert [d["kind"] for d in a.http.get("/api/devices").json()] == ["client"]


def test_deleting_the_owner_ends_the_bridge(
    admin_client: TestClient, player: Player, alice: TestClient, client_factory: Factory, bridge: FakeBridge
) -> None:
    bob = Browser(player, client_factory("bob"), "bob", "bob")
    start(bridge, bob, make_tracks(admin_client, 1))
    owner = player.user_id("alice")
    assert admin_client.delete(f"/api/users/{owner}").status_code == 204
    assert bob.session()["active"] is None
    assert "_close" in [event.type for event in drain(bridge.subscriber)]


# --- history --------------------------------------------------------------------------------------------


def plays(client: TestClient) -> list[tuple[int, int]]:
    with db_session(client) as db:
        return [(p.track_id, p.played_ms) for p in db.scalars(select(PlayHistory).order_by(PlayHistory.id))]


def test_a_play_counts_once(client: TestClient, player: Player, bridge: FakeBridge, a: Browser) -> None:
    tracks = make_tracks(client, 2)
    play_id = start(bridge, a, tracks, repeat="one")
    for step in range(1, 12):
        player.clock.now += 5
        bridge.report(play_id, "playing", step * 5000)
    assert plays(client) == [(tracks[0], 30000)]
    assert [e.data["topic"] for e in drain(a.events) if e.type == "changed"].count("history") == 1
    bridge.report(play_id, "ended")
    play_id = bridge.commands()[-1]["play_id"]
    bridge.report(play_id, "playing", 0)
    player.clock.now += 100
    # At most 10 s count between two reports.
    bridge.report(play_id, "playing", 100000)
    assert len(plays(client)) == 1


def test_a_play_on_a_speaker_marks_the_playlist(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    tracks = make_tracks(client, 2)
    playlist = a.http.post("/api/playlists", json={"name": "P"}).json()["id"]
    a.http.post(f"/api/playlists/{playlist}/tracks", json={"track_ids": tracks})
    play_id = start(bridge, a, tracks)
    a.patch(context={"type": "playlist", "id": playlist})
    for step in range(1, 8):
        player.clock.now += 5
        bridge.report(play_id, "playing", step * 5000)
    assert len(plays(client)) == 1
    assert a.http.get("/api/playlists").json()[0]["last_played_at"] is not None


def test_a_play_moved_to_a_speaker_is_not_counted_again(
    client: TestClient, player: Player, bridge: FakeBridge, a: Browser
) -> None:
    tracks = make_tracks(client, 1)
    kitchen = add_kitchen(a.http)
    for position, expected in ((40000, 0), (20000, 1)):
        a.play(tracks)
        a.report(position)
        a.transfer("output", kitchen)
        play_id = bridge.commands()[-1]["play_id"]
        bridge.report(play_id, "playing", position)
        for step in range(1, 5):
            player.clock.now += 5
            bridge.report(play_id, "playing", position + step * 5000)
        assert len(plays(client)) == expected
        a.transfer("client", "a")


# --- cleanup --------------------------------------------------------------------------------------------


def test_unused_outputs_are_deleted_after_30_days(
    client: TestClient, player: Player, bridge: FakeBridge
) -> None:
    bridge.outputs(output(), output("added"), output("old"))
    bridge.outputs(output())
    with db_session(client) as db:
        for row in db.scalars(select(Output)):
            row.last_seen_at = utcnow() - timedelta(days=31)
            if row.external_id == "added":
                user_id = db.scalar(select(User.id))
                assert user_id is not None
                db.add(UserOutput(user_id=user_id, output_id=row.id, created_at=utcnow()))
        db.commit()
        player.hub.outputs.delete_unused(db, utcnow() - timedelta(days=30))
        assert set(db.scalars(select(Output.external_id))) == {"kitchen", "added"}
