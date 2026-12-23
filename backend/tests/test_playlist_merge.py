"""Merging playlists and forking them."""

from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from betterspotify.config import Settings
from betterspotify.models import PlaylistTrack
from tests.helpers import db_session
from tests.test_playlist_cover import cover_file, png_bytes, upload
from tests.test_playlist_tracks import create_playlist, entries, make_tracks, track_order
from tests.test_private_music import private_song

Factory = Callable[..., TestClient]


def filled(client: TestClient, name: str, track_ids: list[int], visibility: str = "private") -> int:
    playlist_id: int = create_playlist(client, name, visibility)["id"]
    body = {"track_ids": track_ids}
    assert client.post(f"/api/playlists/{playlist_id}/tracks", json=body).status_code == 200
    return playlist_id


def merge(client: TestClient, **body: Any) -> Any:
    return client.post("/api/playlists/merge", json=body)


def fork(client: TestClient, playlist_id: int, name: str = "Fork") -> Any:
    return client.post(f"/api/playlists/{playlist_id}/fork", json={"name": name})


def set_date(client: TestClient, playlist_id: int, track_id: int, date: datetime) -> None:
    with db_session(client) as db:
        entry = db.get(PlaylistTrack, (playlist_id, track_id))
        assert entry is not None
        entry.added_at = date
        db.commit()


def test_merge_into_a_new_playlist(client_factory: Factory) -> None:
    alice = client_factory("alice")
    a, b, c = make_tracks(alice, [1, 2, 3])
    first, second = filled(alice, "First", [b, a]), filled(alice, "Second", [c, a])
    set_date(alice, first, a, datetime(2025, 1, 1))
    set_date(alice, second, a, datetime(2024, 1, 1))

    response = merge(alice, source_ids=[first, second], name="  Both ")

    assert response.status_code == 200
    body = response.json()
    assert (body["added"], body["skipped"]) == (3, 1)
    assert (body["playlist"]["name"], body["playlist"]["visibility"]) == ("Both", "private")
    merged = body["playlist"]["id"]
    assert track_order(alice, merged) == [b, a, c]
    assert entries(alice, merged)[1]["added_at"].startswith("2025-01-01")
    assert (track_order(alice, first), track_order(alice, second)) == ([b, a], [c, a])


def test_merge_into_an_existing_playlist(client_factory: Factory) -> None:
    alice, bob = client_factory("alice"), client_factory("bob")
    a, b, c = make_tracks(alice, [1, 2, 3])
    target = filled(alice, "Target", [a], "collaborative")
    source = filled(bob, "Source", [c, a, b])

    response = merge(bob, source_ids=[source, target], target_id=target)

    assert response.status_code == 200
    assert (response.json()["added"], response.json()["skipped"]) == (2, 1)
    assert track_order(alice, target) == [a, c, b]
    assert entries(alice, target)[1]["added_by"]["username"] == "bob"


def test_merge_permissions(client_factory: Factory) -> None:
    alice, bob = client_factory("alice"), client_factory("bob")
    a, b = make_tracks(alice, [1, 2])
    private, shared = filled(alice, "Private", [a]), filled(alice, "Shared", [a], "shared")
    own = filled(bob, "Own", [b])

    assert merge(bob, source_ids=[own], target_id=shared).status_code == 403
    assert merge(bob, source_ids=[own], target_id=private).status_code == 404
    assert merge(bob, source_ids=[own, private], name="New").status_code == 404
    assert track_order(alice, shared) == [a]
    assert [item["name"] for item in bob.get("/api/playlists").json()] == ["Own"]


@pytest.mark.parametrize(
    "body",
    [
        {"source_ids": [], "name": "New"},
        {"source_ids": [1]},
        {"source_ids": [1], "name": "New", "target_id": 2},
        {"source_ids": [1], "name": "  "},
        {"source_ids": [2**63], "name": "New"},
    ],
)
def test_merge_checks_its_input(client_factory: Factory, body: dict[str, Any]) -> None:
    response = merge(client_factory("alice"), **body)
    assert response.json()["error"]["code"] == "validation_error"


def test_fork_is_an_independent_private_copy(client_factory: Factory, tmp_path: Path) -> None:
    alice, bob = client_factory("alice"), client_factory("bob")
    a, b, c = make_tracks(alice, [1, 2, 3])
    source = filled(alice, "Original", [b, a], "shared")
    alice.patch(f"/api/playlists/{source}", json={"description": "Good songs"})
    upload(alice, source, "cover.png", png_bytes(tmp_path, 700, 700), "image/png")
    set_date(alice, source, a, datetime(2025, 1, 1))

    response = fork(bob, source, "Mine")

    assert response.status_code == 201
    body = response.json()
    assert (body["name"], body["description"], body["visibility"]) == ("Mine", "Good songs", "private")
    assert (body["owner"]["username"], body["has_custom_cover"], body["followed"]) == ("bob", True, False)
    copy = body["id"]
    assert track_order(bob, copy) == [b, a]
    assert entries(bob, copy)[1]["added_at"].startswith("2025-01-01")
    assert alice.get(f"/api/playlists/{copy}").status_code == 404

    alice.post(f"/api/playlists/{source}/tracks", json={"track_ids": [c]})
    assert alice.delete(f"/api/playlists/{source}").status_code == 204
    assert track_order(bob, copy) == [b, a]
    assert cover_file(bob, copy).is_file()


def test_fork_of_a_private_playlist_is_not_found(client_factory: Factory) -> None:
    alice, bob = client_factory("alice"), client_factory("bob")
    source = filled(alice, "Original", [])
    assert fork(bob, source).status_code == 404
    assert fork(alice, source, " ").json()["error"]["code"] == "validation_error"


def test_private_songs_of_others_are_left_out(
    admin_client: TestClient, client_factory: Factory, settings: Settings
) -> None:
    bob = client_factory("bob")
    a, b = make_tracks(admin_client, [1, 2])
    secret = private_song(bob, settings)
    source = filled(bob, "Mix", [a, secret, b], "shared")

    copy = fork(admin_client, source).json()["id"]
    merged = merge(admin_client, source_ids=[source], name="New").json()
    own = fork(bob, source).json()["id"]

    assert track_order(admin_client, copy) == [a, b]
    assert (merged["added"], merged["skipped"]) == (2, 0)
    assert track_order(bob, own) == [a, secret, b]
    with db_session(admin_client) as db:
        assert db.get(PlaylistTrack, (copy, secret)) is None
        assert db.get(PlaylistTrack, (merged["playlist"]["id"], secret)) is None
