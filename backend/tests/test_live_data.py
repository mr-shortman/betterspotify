"""`changed` events: who hears of a change of playlists, likes, history and settings."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient

from betterspotify.events import Subscriber
from tests.player_helpers import Player, drain, make_tracks

Factory = Callable[..., TestClient]


class Listener:
    def __init__(self, player: Player, username: str, is_admin: bool = False) -> None:
        self.subscriber: Subscriber = player.bus.subscribe(player.user_id(username), is_admin)

    def changes(self) -> list[dict[str, Any]]:
        return [event.data for event in drain(self.subscriber) if event.type == "changed"]

    def closed(self) -> bool:
        return any(event.type == "_close" for event in drain(self.subscriber))


@pytest.fixture
def player(client: TestClient) -> Player:
    return Player(client)


def test_private_topics_reach_only_the_user(
    admin_client: TestClient, client_factory: Factory, player: Player
) -> None:
    alice = client_factory("alice")
    client_factory("bob")
    mine, bobs, admin = Listener(player, "alice"), Listener(player, "bob"), Listener(player, "admin", True)
    [track] = make_tracks(admin_client, 1)
    me = {"X-Client-Id": "tab"}

    assert alice.put(f"/api/likes/{track}", headers=me).status_code == 204
    assert mine.changes() == [{"topic": "likes", "by": "tab", "track_id": track, "liked": True}]
    alice.put(f"/api/likes/{track}")
    assert mine.changes() == []
    alice.delete(f"/api/likes/{track}")
    assert mine.changes() == [{"topic": "likes", "by": None, "track_id": track, "liked": False}]
    alice.post("/api/history", json={"track_id": track, "played_ms": 60000})
    alice.patch("/api/me", json={"theme": "light"})
    playlist = alice.post("/api/playlists", json={"name": "Secret"}).json()["id"]
    assert [(c["topic"], c.get("playlist_id")) for c in mine.changes()] == [
        ("history", None),
        ("me", None),
        ("playlists", playlist),
    ]
    assert bobs.changes() == admin.changes() == []


def test_everybody_hears_of_a_public_playlist(client_factory: Factory, player: Player) -> None:
    alice, bob = client_factory("alice"), client_factory("bob")
    listener = Listener(player, "bob")
    tracks = make_tracks(alice, 2)
    path = f"/api/playlists/{alice.post('/api/playlists', json={'name': 'P'}).json()['id']}"
    assert listener.changes() == []
    steps: list[Callable[[], Any]] = [
        lambda: alice.patch(path, json={"visibility": "collaborative"}),
        lambda: alice.post(f"{path}/tracks", json={"track_ids": tracks}),
        lambda: alice.patch(f"{path}/tracks/order", json={"track_ids": tracks[::-1]}),
        lambda: alice.request("DELETE", f"{path}/tracks", json={"track_ids": tracks[:1]}),
        lambda: bob.put(f"{path}/follow"),
        lambda: bob.delete(f"{path}/follow"),
        # Bob has to notice that he does not see it any more.
        lambda: alice.patch(path, json={"visibility": "private"}),
    ]
    for step in steps:
        assert step().status_code in (200, 204)
        assert [change["topic"] for change in listener.changes()] == ["playlists"]
    alice.post(f"{path}/tracks", json={"track_ids": tracks[:1]})
    alice.delete(path)
    assert listener.changes() == []


def test_renaming_an_artist_changes_the_library(client_factory: Factory, player: Player) -> None:
    alice = client_factory("alice")
    listener = Listener(player, "alice")
    make_tracks(alice, 1)
    [artist] = alice.get("/api/artists").json()
    assert alice.patch(f"/api/artists/{artist['id']}", json={"name": "New"}).status_code == 200
    assert [change["topic"] for change in listener.changes()] == ["library"]


def login(client: TestClient, player: Player) -> tuple[TestClient, Subscriber]:
    """Another login of alice with an open stream."""
    http = TestClient(client.app, headers=dict(client.headers))
    http.post("/api/auth/login", json={"username": "alice", "password": "password123"})
    [current] = [s for s in http.get("/api/me/sessions").json() if s["current"]]
    connection = player.hub.connect(player.user_id("alice"), session_id=current["id"])
    drain(connection.subscriber)
    return http, connection.subscriber


def types(subscriber: Subscriber) -> list[str]:
    return [event.type for event in drain(subscriber)]


def test_streams_end_with_their_login(client_factory: Factory, player: Player) -> None:
    alice = client_factory("alice")
    pc, pc_stream = login(alice, player)
    _, phone_stream = login(alice, player)
    sessions = {s["id"] for s in pc.get("/api/me/sessions").json() if not s["current"]}
    assert phone_stream.session_id in sessions
    assert pc.delete(f"/api/me/sessions/{phone_stream.session_id}").status_code == 204
    assert (types(phone_stream), types(pc_stream)) == (["_close"], [])

    _, tablet_stream = login(alice, player)
    change = {"current_password": "password123", "new_password": "password456"}
    assert pc.post("/api/me/password", json=change).status_code == 204
    # The browser gets a new cookie. Its old stream must reconnect with the replacement.
    assert (types(tablet_stream), types(pc_stream)) == (["_close"], ["_close"])
    [current] = pc.get("/api/me/sessions").json()
    assert current["current"] and current["id"] != pc_stream.session_id


def test_streams_end_when_the_user_is_deleted_or_gets_another_role(
    admin_client: TestClient, client_factory: Factory, player: Player
) -> None:
    client_factory("alice")
    user_id = player.user_id("alice")
    listener = Listener(player, "alice")
    assert admin_client.patch(f"/api/users/{user_id}", json={"role": "admin"}).status_code == 200
    assert listener.closed()
    listener = Listener(player, "alice")
    assert admin_client.delete(f"/api/users/{user_id}").status_code == 204
    assert listener.closed()
