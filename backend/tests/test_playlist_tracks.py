"""Playlist entry tests: add, remove, reorder."""

from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from betterspotify.models import Playlist, utcnow
from tests.helpers import create_track, db_session


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def yid(n: int) -> str:
    return f"pl{n:09d}"


def create_playlist(
    client: TestClient,
    name: str = "Playlist",
    visibility: str = "private",
) -> dict[str, Any]:
    response = client.post("/api/playlists", json={"name": name, "visibility": visibility})
    assert response.status_code == 201
    body: dict[str, Any] = response.json()
    return body


def make_tracks(client: TestClient, ids: list[int], statuses: dict[int, str] | None = None) -> list[int]:
    settings = app_for(client).state.settings
    with db_session(client) as db:
        track_ids = []
        for n in ids:
            status = (statuses or {}).get(n, "ready")
            track = create_track(db, settings, yid(n), title=f"Track {n}", status=status, with_file=False)
            track_ids.append(track.id)
        return track_ids


def entries(client: TestClient, playlist_id: int) -> list[dict[str, Any]]:
    response = client.get(f"/api/playlists/{playlist_id}")
    assert response.status_code == 200
    return cast(list[dict[str, Any]], response.json()["entries"])


def track_order(client: TestClient, playlist_id: int) -> list[int]:
    return [entry["track"]["id"] for entry in entries(client, playlist_id)]


def delete_with_body(client: TestClient, url: str, body: dict[str, Any]):
    return client.request("DELETE", url, json=body)


def old_updated_at(client: TestClient, playlist_id: int) -> datetime:
    with db_session(client) as db:
        row = db.get(Playlist, playlist_id)
        assert row is not None
        row.updated_at = utcnow() - timedelta(days=1)
        db.commit()
        return row.updated_at


def test_add_at_positions_and_insert_at_position(client_factory) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)
    pid = playlist["id"]
    first, second, third, fourth = make_tracks(alice, [1, 2, 3, 4])

    response = alice.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [first, second, third]})
    assert response.status_code == 200
    assert response.json() == {"added": 3, "skipped": 0}
    assert track_order(alice, pid) == [first, second, third]
    assert [entry["position"] for entry in entries(alice, pid)] == [0, 1, 2]

    response = alice.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [fourth], "position": 1})
    assert response.status_code == 200
    assert response.json() == {"added": 1, "skipped": 0}
    assert track_order(alice, pid) == [first, fourth, second, third]
    assert [entry["position"] for entry in entries(alice, pid)] == [0, 1, 2, 3]


def test_add_skips_duplicates_and_rejects_unknown_tracks(client_factory) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)
    pid = playlist["id"]
    second, third, fourth, fifth = make_tracks(alice, [1, 2, 3, 4, 5])[1:]

    assert alice.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [second]}).status_code == 200

    response = alice.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [second, fifth, fifth]})
    assert response.status_code == 200
    assert response.json() == {"added": 1, "skipped": 1}
    assert track_order(alice, pid) == [second, fifth]

    before = track_order(alice, pid)
    response = alice.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [third, 999]})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "track_not_found"
    assert track_order(alice, pid) == before

    # A position beyond the end is clamped, a negative one to the start.
    beyond = alice.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [third], "position": 100})
    assert beyond.status_code == 200
    assert track_order(alice, pid) == [second, fifth, third]
    negative = alice.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [fourth], "position": -5})
    assert negative.status_code == 200
    assert track_order(alice, pid) == [fourth, second, fifth, third]


def test_remove_ignores_unknown_ids_and_renumbers(client_factory) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)
    pid = playlist["id"]
    first, second, third, fourth = make_tracks(alice, [1, 2, 3, 4])
    assert (
        alice.post(
            f"/api/playlists/{pid}/tracks", json={"track_ids": [first, second, third, fourth]}
        ).status_code
        == 200
    )

    response = delete_with_body(alice, f"/api/playlists/{pid}/tracks", {"track_ids": [fourth, 999]})
    assert response.status_code == 204
    assert track_order(alice, pid) == [first, second, third]
    assert [entry["position"] for entry in entries(alice, pid)] == [0, 1, 2]


def test_reorder_requires_exact_permutation(client_factory) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)
    pid = playlist["id"]
    first, second, third = make_tracks(alice, [1, 2, 3])
    assert (
        alice.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [first, second, third]}).status_code
        == 200
    )

    response = alice.patch(f"/api/playlists/{pid}/tracks/order", json={"track_ids": [third, first, second]})
    assert response.status_code == 204
    assert track_order(alice, pid) == [third, first, second]
    assert [entry["position"] for entry in entries(alice, pid)] == [0, 1, 2]

    for bad in ([third, first], [third, first, second, second], [third, first, 9]):
        bad_response = alice.patch(f"/api/playlists/{pid}/tracks/order", json={"track_ids": bad})
        assert bad_response.status_code == 400, bad
        assert bad_response.json()["error"]["code"] == "order_mismatch", bad
    assert track_order(alice, pid) == [third, first, second]


def test_collaborative_playlist_allows_add_remove_own_and_reorder(client_factory) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    playlist = create_playlist(alice, visibility="collaborative")
    pid = playlist["id"]
    alice_track, bob_track = make_tracks(alice, [1, 7])

    added = bob.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [bob_track]})
    assert added.status_code == 200
    assert added.json() == {"added": 1, "skipped": 0}
    bob_entry = next(entry for entry in entries(bob, pid) if entry["track"]["id"] == bob_track)
    assert bob_entry["added_by"]["username"] == "bob"
    assert bob_entry["can_remove"] is True

    removed = delete_with_body(bob, f"/api/playlists/{pid}/tracks", {"track_ids": [bob_track]})
    assert removed.status_code == 204
    assert track_order(bob, pid) == []

    assert (
        alice.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [alice_track, bob_track]}).status_code
        == 200
    )
    forbidden = delete_with_body(bob, f"/api/playlists/{pid}/tracks", {"track_ids": [alice_track]})
    assert forbidden.status_code == 403
    assert forbidden.json()["error"]["code"] == "forbidden"
    assert track_order(bob, pid) == [alice_track, bob_track]

    reordered = bob.patch(f"/api/playlists/{pid}/tracks/order", json={"track_ids": [bob_track, alice_track]})
    assert reordered.status_code == 204
    assert track_order(bob, pid) == [bob_track, alice_track]


def test_shared_and_private_playlists_refuse_others(client_factory) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    shared = create_playlist(alice, "Shared", "shared")
    private = create_playlist(alice, "Private", "private")
    track_id = make_tracks(alice, [1])[0]

    forbidden = bob.post(f"/api/playlists/{shared['id']}/tracks", json={"track_ids": [track_id]})
    assert forbidden.status_code == 403
    assert forbidden.json()["error"]["code"] == "forbidden"
    forbidden_remove = delete_with_body(
        bob, f"/api/playlists/{shared['id']}/tracks", {"track_ids": [track_id]}
    )
    assert forbidden_remove.status_code == 403
    forbidden_reorder = bob.patch(
        f"/api/playlists/{shared['id']}/tracks/order", json={"track_ids": [track_id]}
    )
    assert forbidden_reorder.status_code == 403

    not_found = bob.post(f"/api/playlists/{private['id']}/tracks", json={"track_ids": [track_id]})
    assert not_found.status_code == 404
    assert not_found.json()["error"]["code"] == "playlist_not_found"
    not_found_remove = delete_with_body(
        bob, f"/api/playlists/{private['id']}/tracks", {"track_ids": [track_id]}
    )
    assert not_found_remove.status_code == 404
    not_found_reorder = bob.patch(
        f"/api/playlists/{private['id']}/tracks/order", json={"track_ids": [track_id]}
    )
    assert not_found_reorder.status_code == 404


def test_not_ready_tracks_can_be_added(client_factory) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)
    pid = playlist["id"]
    pending_id = make_tracks(alice, [1], statuses={1: "pending"})[0]

    response = alice.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [pending_id]})
    assert response.status_code == 200
    assert response.json() == {"added": 1, "skipped": 0}
    entry = entries(alice, pid)[0]
    assert entry["track"]["status"] == "pending"


def test_every_change_bumps_updated_at(client_factory) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)
    pid = playlist["id"]
    first, second = make_tracks(alice, [1, 2])

    old = old_updated_at(alice, pid)
    assert alice.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [first, second]}).status_code == 200
    with db_session(alice) as db:
        row = db.get(Playlist, pid)
        assert row is not None
        assert row.updated_at > old

    old = old_updated_at(alice, pid)
    assert delete_with_body(alice, f"/api/playlists/{pid}/tracks", {"track_ids": [second]}).status_code == 204
    with db_session(alice) as db:
        row = db.get(Playlist, pid)
        assert row is not None
        assert row.updated_at > old

    old = old_updated_at(alice, pid)
    assert alice.patch(f"/api/playlists/{pid}/tracks/order", json={"track_ids": [first]}).status_code == 204
    with db_session(alice) as db:
        row = db.get(Playlist, pid)
        assert row is not None
        assert row.updated_at > old


def test_unknown_playlist_is_not_found(client_factory) -> None:
    alice = client_factory("alice")
    empty: dict[str, list[int]] = {"track_ids": []}
    for response in (
        alice.post("/api/playlists/999999/tracks", json=empty),
        delete_with_body(alice, "/api/playlists/999999/tracks", empty),
        alice.patch("/api/playlists/999999/tracks/order", json=empty),
    ):
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "playlist_not_found"


def test_playlists_of_a_track(admin_client: TestClient, client_factory: Callable[[str], TestClient]) -> None:
    alice = client_factory("alice")
    [track, other] = make_tracks(admin_client, [1, 2])
    own = create_playlist(alice)["id"]
    without = create_playlist(alice, "Without")["id"]
    together = create_playlist(admin_client, "Together", "collaborative")["id"]
    not_followed = create_playlist(admin_client, "Not followed", "shared")["id"]
    secret = create_playlist(admin_client, "Secret")["id"]
    for client, playlist_id in ((alice, own), (admin_client, together), (admin_client, not_followed)):
        client.post(f"/api/playlists/{playlist_id}/tracks", json={"track_ids": [track]})
    admin_client.post(f"/api/playlists/{secret}/tracks", json={"track_ids": [track]})
    alice.post(f"/api/playlists/{without}/tracks", json={"track_ids": [other]})
    alice.put(f"/api/playlists/{together}/follow")

    assert alice.get(f"/api/tracks/{track}/playlists").json() == [
        {"playlist_id": own, "can_remove": True},
        {"playlist_id": together, "can_remove": False},
    ]
    alice.post(f"/api/playlists/{together}/tracks", json={"track_ids": [other]})
    assert {"playlist_id": together, "can_remove": True} in alice.get(f"/api/tracks/{other}/playlists").json()
    assert alice.get("/api/tracks/999/playlists").status_code == 404
