"""Login and queue commands of native apps."""

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.helpers import create_user, db_session
from tests.player_helpers import Browser, Player, drain, make_tracks, set_status

Factory = Callable[..., TestClient]
CASES: list[dict[str, Any]] = [
    case
    for case in json.loads(
        (Path(__file__).parents[2] / "shared" / "queue-cases.json").read_text(encoding="utf-8")
    )
    # Only the apps begin a radio, and the server goes on with it (`extend_context`). Only they keep a
    # suggestion of the smart shuffle.
    if case["command"]["type"] not in ("start_radio", "accept_suggestion")
]


def code(response: Any) -> str:
    return str(response.json()["error"]["code"])


# --- login --------------------------------------------------------------------------------------------


@pytest.fixture
def phone(app: FastAPI, client: TestClient) -> TestClient:
    """A native app: no cookies, no Origin header, only its token."""
    with db_session(client) as db:
        create_user(db, "alice")
    http = TestClient(app)
    answer = http.post(
        "/api/auth/app-login",
        json={"username": "alice", "password": "password123", "device_name": "Pixel 9"},
    )
    assert answer.status_code == 200
    assert answer.json()["user"]["username"] == "alice"
    assert not http.cookies
    http.headers["Authorization"] = f"Bearer {answer.json()['token']}"
    return http


def test_an_app_uses_its_token_for_everything(client: TestClient, phone: TestClient) -> None:
    assert phone.get("/api/auth/me").json()["username"] == "alice"
    [track] = make_tracks(client, 1)
    assert phone.put(f"/api/likes/{track}").status_code == 204
    [session] = phone.get("/api/me/sessions").json()
    assert session["user_agent"] == "Homejam app (Pixel 9)"
    assert session["current"] is True
    assert phone.post("/api/auth/logout").status_code == 204
    assert phone.get("/api/auth/me").status_code == 401


def test_app_login_checks_the_password_and_is_limited(app: FastAPI, phone: TestClient) -> None:
    http = TestClient(app)
    wrong = {"username": "alice", "password": "wrong", "device_name": "x"}
    answers = [http.post("/api/auth/app-login", json=wrong) for _ in range(5)]
    assert (answers[0].status_code, code(answers[0])) == (401, "invalid_credentials")
    assert (answers[-1].status_code, code(answers[-1])) == (429, "rate_limited")


def test_native_password_change_keeps_only_the_calling_app(client: TestClient, phone: TestClient) -> None:
    login = {"username": "alice", "password": "password123"}
    assert client.post("/api/auth/login", json=login).status_code == 200
    change = {"current_password": login["password"], "new_password": "different-password"}
    response = phone.post("/api/me/password", json=change)
    assert response.status_code == 204 and "set-cookie" not in response.headers
    assert phone.get("/api/auth/me").status_code == 200
    assert client.get("/api/auth/me").status_code == 401


def test_a_bearer_token_switches_cookies_off(client_factory: Factory) -> None:
    browser = client_factory("bob")
    del browser.headers["Origin"]
    refused = browser.patch("/api/me", json={"theme": "light"})
    assert (refused.status_code, code(refused)) == (403, "bad_origin")
    for token in ("ba_unknown", "bs_unknown", browser.cookies["bs_session"]):
        answer = browser.patch(
            "/api/me", json={"theme": "light"}, headers={"Authorization": f"Bearer {token}"}
        )
        assert (answer.status_code, code(answer)) == (401, "not_authenticated")


def test_basic_auth_of_a_proxy_changes_nothing(client_factory: Factory) -> None:
    browser = client_factory("bob")
    basic = {"Authorization": "Basic Ym9iOng="}
    assert browser.patch("/api/me", json={"theme": "light"}, headers=basic).status_code == 200
    del browser.headers["Origin"]
    refused = browser.patch("/api/me", json={"theme": "light"}, headers=basic)
    assert (refused.status_code, code(refused)) == (403, "bad_origin")


# --- commands -----------------------------------------------------------------------------------------


@pytest.fixture
def player(client: TestClient) -> Player:
    return Player(client)


@pytest.fixture
def a(player: Player, phone: TestClient) -> Browser:
    return Browser(player, phone, "alice", "a")


@pytest.fixture
def b(player: Player, phone: TestClient) -> Browser:
    return Browser(player, phone, "alice", "b")


def send(browser: Browser, command: dict[str, Any], command_id: str = "1") -> Any:
    return browser.http.post(
        "/api/player/command",
        json={"client_id": browser.id, "command_id": command_id, "command": command},
    )


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_shared_queue_cases(
    monkeypatch: pytest.MonkeyPatch, client: TestClient, player: Player, a: Browser, case: dict[str, Any]
) -> None:
    # The server puts the order right afterwards; here it is about the rules that the apps have, too.
    monkeypatch.setattr(player.hub, "_is_mixed", lambda *_: False)
    tracks = make_tracks(client, 9)
    ids = dict(enumerate(tracks, start=1))
    numbers = {track_id: number for number, track_id in ids.items()}
    state = case["state"]
    if state["queue"] or state["shuffle"]:
        smart = {"smart_shuffle": True} if state.get("smart_shuffle") else {}
        original = state["original_queue"]
        response = a.patch(
            queue=[ids[n] for n in state["queue"]],
            original_queue=[ids[n] for n in original] if original is not None else None,
            queued=state.get("queued", []),
            index=state["index"],
            shuffle=state["shuffle"],
            **smart,
            repeat=state["repeat"],
            is_playing=True,
            position_ms=state["position_ms"],
        )
        assert response.status_code == 200, response.text
        if not state["is_playing"]:
            a.patch(is_playing=False)
    for number in case.get("unready", []):
        set_status(client, ids[number], "pending")
    values = list(case.get("random", []))
    player.hub.random = lambda: values.pop(0)

    command = dict(case["command"])
    if "track_ids" in command:
        command["track_ids"] = [ids[n] for n in command["track_ids"]]
    before = a.session()
    if command["type"] in ("remove", "move", "jump"):
        command["queue_revision"] = before["queue_revision"]
    if command["type"] == "ended":
        command["position_revision"] = before["position_revision"]
    response = send(a, command)
    assert response.status_code == 200, response.text

    session = response.json()
    queue = a.http.get("/api/player/queue").json()
    original = queue["original_queue"]
    result = session | {
        "queue": [numbers[i] for i in queue["queue"]],
        "original_queue": original and [numbers[i] for i in original],
        "queued": queue["queued"],
    }
    assert {name: result[name] for name in case["expected"]} == case["expected"]


def test_commands_act_on_the_active_device(client: TestClient, a: Browser, b: Browser) -> None:
    tracks = make_tracks(client, 3)
    context = {"type": "playlist", "id": 7}
    started = send(
        a, {"type": "play_context", "track_ids": tracks, "index": 1, "context": context}, "1"
    ).json()
    assert (started["active"]["id"], started["track_id"], started["context"]) == ("a", tracks[1], context)
    drain(a.events)
    paused = send(b, {"type": "pause"}, "2").json()
    assert (paused["active"]["id"], paused["is_playing"]) == ("a", False)
    assert [event.type for event in drain(a.events)] == ["player"]


def test_a_repeated_command_changes_nothing(client: TestClient, a: Browser) -> None:
    a.play(make_tracks(client, 3))
    first = send(a, {"type": "next"}, "same").json()
    again = send(a, {"type": "next"}, "same").json()
    assert again["index"] == first["index"] == 1
    assert send(a, {"type": "next"}, "other").json()["index"] == 2


def test_a_queue_index_needs_the_current_queue(client: TestClient, a: Browser, b: Browser) -> None:
    old = a.play(make_tracks(client, 3))
    send(b, {"type": "shuffle", "on": True}, "1")
    for command in ({"type": "remove", "index": 1}, {"type": "move", "from": 1, "to": 2}):
        refused = send(a, command | {"queue_revision": old["queue_revision"]}, f"x{command['type']}")
        assert (refused.status_code, code(refused)) == (409, "player_conflict")


def test_ended_only_counts_for_the_track_that_played(client: TestClient, a: Browser, b: Browser) -> None:
    old = a.play(make_tracks(client, 3))
    ended = {"type": "ended", "position_revision": old["position_revision"]}
    denied = send(b, ended, "1")
    assert (denied.status_code, code(denied)) == (409, "not_active")
    send(b, {"type": "next"}, "2")
    assert send(a, ended, "3").json()["index"] == 1


def test_invalid_commands_are_422(a: Browser) -> None:
    for command in (
        {"type": "dance"},
        {"type": "seek"},
        {"type": "seek", "position_ms": -1},
        {"type": "play_context", "track_ids": list(range(1001)), "index": 0},
    ):
        response = send(a, command)
        assert (response.status_code, code(response)) == (422, "validation_error")
