"""When a user last heard a playlist: `last_played_at`."""

from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.player_helpers import Browser, Player, drain, make_tracks


@pytest.fixture
def player(client: TestClient) -> Player:
    return Player(client)


def new_playlist(http: TestClient, tracks: list[int], visibility: str = "private") -> int:
    playlist: int = http.post("/api/playlists", json={"name": "P", "visibility": visibility}).json()["id"]
    http.post(f"/api/playlists/{playlist}/tracks", json={"track_ids": tracks})
    return playlist


def last_played(http: TestClient) -> dict[int, str | None]:
    return {item["id"]: item["last_played_at"] for item in http.get("/api/playlists").json()}


def play_playlist(browser: Browser, playlist: int, queue: list[int]) -> None:
    context = {"type": "playlist", "id": playlist}
    response = browser.patch(queue=queue, index=0, context=context, is_playing=True)
    assert response.status_code == 200, response.text


def count(http: TestClient, track: int, played_at: str | None = None) -> None:
    body: dict[str, Any] = {"track_id": track, "played_ms": 60000}
    if played_at is not None:
        body["played_at"] = played_at
    assert http.post("/api/history", json=body).status_code == 204


def test_a_counted_song_marks_the_playlist_it_plays_from(client_factory: Any, player: Player) -> None:
    alice, bob = client_factory("alice"), client_factory("bob")
    tracks = make_tracks(alice, 3)
    # The first song is in both, but only one of them plays.
    heard = new_playlist(alice, tracks[:2], "shared")
    other = new_playlist(alice, tracks[:1])
    bob.put(f"/api/playlists/{heard}/follow")
    browser = Browser(player, alice, "alice", "a")

    play_playlist(browser, heard, tracks)
    assert last_played(alice) == {heard: None, other: None}, "starting it is not hearing it"
    count(alice, tracks[2], "2026-02-01T10:00:00Z")
    assert last_played(alice) == {heard: None, other: None}, "queued by the user, not from the playlist"

    drain(browser.events)
    count(alice, tracks[0], "2026-02-02T10:00:00Z")
    assert last_played(alice) == {heard: "2026-02-02T10:00:00Z", other: None}
    assert alice.get(f"/api/playlists/{heard}").json()["last_played_at"] == "2026-02-02T10:00:00Z"
    assert last_played(bob) == {heard: None}, "nobody learns what others hear"
    assert "history" in [event.data.get("topic") for event in drain(browser.events)]


def test_an_older_play_does_not_turn_the_time_back(client_factory: Any, player: Player) -> None:
    alice = client_factory("alice")
    tracks = make_tracks(alice, 2)
    playlist = new_playlist(alice, tracks)
    play_playlist(Browser(player, alice, "alice", "a"), playlist, tracks)
    count(alice, tracks[0], "2026-02-02T10:00:00Z")
    plays = [
        {"track_id": tracks[1], "played_ms": 60000, "played_at": f"2026-0{month}-01T10:00:00Z"}
        for month in (3, 1)
    ]
    assert alice.post("/api/history/batch", json={"plays": plays}).status_code == 204
    assert last_played(alice) == {playlist: "2026-03-01T10:00:00Z"}
    assert alice.delete(f"/api/playlists/{playlist}").status_code == 204
    count(alice, tracks[0])


def test_songs_without_a_playlist_mark_none(client_factory: Any, player: Player) -> None:
    alice = client_factory("alice")
    tracks = make_tracks(alice, 1)
    playlist = new_playlist(alice, tracks)
    Browser(player, alice, "alice", "a").play(tracks)
    count(alice, tracks[0])
    assert last_played(alice) == {playlist: None}
