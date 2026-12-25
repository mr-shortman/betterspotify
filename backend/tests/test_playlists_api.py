"""Playlist CRUD, visibility, follow and output tests."""

from datetime import timedelta
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from homejam.models import Playlist, PlaylistFollow, PlaylistTrack, User, utcnow
from tests.helpers import create_track, db_session


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def yid(n: int) -> str:
    return f"pl{n:09d}"


def create_playlist(
    client: TestClient,
    name: str = "Playlist",
    visibility: str = "private",
    description: str = "",
) -> dict[str, Any]:
    response = client.post(
        "/api/playlists",
        json={"name": name, "description": description, "visibility": visibility},
    )
    assert response.status_code == 201
    body: dict[str, Any] = response.json()
    return body


def test_the_same_playlist_is_not_made_twice(client_factory) -> None:
    alice, bob = client_factory("alice"), client_factory("bob")
    first = alice.post("/api/playlists", json={"name": "Mix", "key": "k1"}).json()
    # The answer was lost, and the app tries again.
    assert alice.post("/api/playlists", json={"name": "Mix", "key": "k1"}).json()["id"] == first["id"]
    assert alice.post("/api/playlists", json={"name": "Mix", "key": "k2"}).json()["id"] != first["id"]
    assert bob.post("/api/playlists", json={"name": "Mix", "key": "k1"}).json()["owner"]["username"] == "bob"
    assert alice.delete(f"/api/playlists/{first['id']}").status_code == 204
    assert alice.post("/api/playlists", json={"name": "Mix", "key": "k1"}).status_code == 201
    assert len(alice.get("/api/playlists").json()) == 2


def test_create_playlist_defaults(client_factory) -> None:
    alice = client_factory("alice")

    response = alice.post("/api/playlists", json={"name": "  Road Trip  "})

    assert response.status_code == 201
    body = response.json()
    assert body["name"] == "Road Trip"
    assert body["description"] == ""
    assert body["visibility"] == "private"
    assert body["owner"]["username"] == "alice"
    assert body["track_count"] == 0
    assert body["duration_s"] == 0
    assert body["cover_youtube_ids"] == []
    assert body["has_custom_cover"] is False
    assert body["followed"] is False
    assert body["is_owner"] is True
    assert body["can_add"] is True
    assert body["can_reorder"] is True
    assert body["created_at"].endswith("Z")
    assert body["updated_at"].endswith("Z")

    detail = alice.get(f"/api/playlists/{body['id']}")
    assert detail.status_code == 200
    assert detail.json()["entries"] == []


@pytest.mark.parametrize(
    ("visibility", "can_see", "can_add", "can_reorder"),
    [
        ("private", False, False, False),
        ("shared", True, False, False),
        ("collaborative", True, True, True),
    ],
)
def test_permission_matrix(
    visibility: str,
    can_see: bool,
    can_add: bool,
    can_reorder: bool,
    client_factory,
) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    playlist = create_playlist(alice, visibility=visibility)
    pid = playlist["id"]

    if not can_see:
        for method, url, kwargs in (
            ("get", f"/api/playlists/{pid}", {}),
            ("patch", f"/api/playlists/{pid}", {"json": {"name": "Stolen"}}),
            ("delete", f"/api/playlists/{pid}", {}),
        ):
            response = getattr(bob, method)(url, **kwargs)
            assert response.status_code == 404, url
            assert response.json()["error"]["code"] == "playlist_not_found"
        return

    detail = bob.get(f"/api/playlists/{pid}")
    assert detail.status_code == 200
    body = detail.json()
    assert body["is_owner"] is False
    assert body["can_add"] is can_add
    assert body["can_reorder"] is can_reorder

    patch = bob.patch(f"/api/playlists/{pid}", json={"name": "Stolen"})
    assert patch.status_code == 403
    assert patch.json()["error"]["code"] == "forbidden"
    delete = bob.delete(f"/api/playlists/{pid}")
    assert delete.status_code == 403
    assert delete.json()["error"]["code"] == "forbidden"


def test_library_and_discover_scopes(client_factory) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    private = create_playlist(alice, "Private", "private")
    shared = create_playlist(alice, "Shared", "shared")
    collaborative = create_playlist(alice, "Collaborative", "collaborative")
    bob_own = create_playlist(bob, "Bob Own", "private")
    assert bob.put(f"/api/playlists/{shared['id']}/follow").status_code == 204

    library = bob.get("/api/playlists?scope=library")
    assert library.status_code == 200
    library_by_id = {item["id"]: item for item in library.json()}
    assert set(library_by_id) == {bob_own["id"], shared["id"]}
    assert library_by_id[bob_own["id"]]["is_owner"] is True
    assert library_by_id[shared["id"]]["followed"] is True
    assert library_by_id[shared["id"]]["is_owner"] is False
    assert library_by_id[shared["id"]]["can_add"] is False
    assert library_by_id[shared["id"]]["can_reorder"] is False

    discover = bob.get("/api/playlists?scope=discover")
    assert discover.status_code == 200
    discover_by_id = {item["id"]: item for item in discover.json()}
    assert set(discover_by_id) == {collaborative["id"]}
    assert discover_by_id[collaborative["id"]]["can_add"] is True
    assert discover_by_id[collaborative["id"]]["can_reorder"] is True
    assert private["id"] not in discover_by_id
    assert shared["id"] not in discover_by_id
    assert bob_own["id"] not in discover_by_id


def test_follow_unfollow_and_private_removes_follows(client_factory) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    shared = create_playlist(alice, "Shared", "shared")
    pid = shared["id"]

    assert bob.put(f"/api/playlists/{pid}/follow").status_code == 204
    assert bob.get(f"/api/playlists/{pid}").json()["followed"] is True
    library = bob.get("/api/playlists?scope=library").json()
    assert any(item["id"] == pid and item["followed"] is True for item in library)

    assert bob.put(f"/api/playlists/{pid}/follow").status_code == 204
    with db_session(bob) as db:
        assert (
            db.scalar(
                select(func.count()).select_from(PlaylistFollow).where(PlaylistFollow.playlist_id == pid)
            )
            == 1
        )

    own = alice.put(f"/api/playlists/{pid}/follow")
    assert own.status_code == 400
    assert own.json()["error"]["code"] == "cannot_follow"

    private = create_playlist(alice, "Private", "private")
    own_private = alice.put(f"/api/playlists/{private['id']}/follow")
    assert own_private.status_code == 400
    assert own_private.json()["error"]["code"] == "cannot_follow"
    other_private = bob.put(f"/api/playlists/{private['id']}/follow")
    assert other_private.status_code == 400
    assert other_private.json()["error"]["code"] == "cannot_follow"

    # Bob unfollows idempotently.
    assert bob.delete(f"/api/playlists/{pid}/follow").status_code == 204
    assert bob.delete(f"/api/playlists/{pid}/follow").status_code == 204
    assert not any(item["id"] == pid for item in bob.get("/api/playlists?scope=library").json())
    assert bob.put(f"/api/playlists/{pid}/follow").status_code == 204

    # Setting the playlist back to private removes all follows.
    patched = alice.patch(f"/api/playlists/{pid}", json={"visibility": "private"})
    assert patched.status_code == 200
    assert not any(item["id"] == pid for item in bob.get("/api/playlists?scope=library").json())
    assert bob.get(f"/api/playlists/{pid}").status_code == 404
    after_private_follow = bob.put(f"/api/playlists/{pid}/follow")
    assert after_private_follow.status_code == 400
    assert after_private_follow.json()["error"]["code"] == "cannot_follow"
    with db_session(alice) as db:
        assert (
            db.scalar(
                select(func.count()).select_from(PlaylistFollow).where(PlaylistFollow.playlist_id == pid)
            )
            == 0
        )


def test_patch_updates_fields_and_touches_updated_at(client_factory) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice, "Old")
    pid = playlist["id"]
    old_time = utcnow() - timedelta(days=1)
    with db_session(alice) as db:
        row = db.get(Playlist, pid)
        assert row is not None
        row.updated_at = old_time
        db.commit()

    response = alice.patch(
        f"/api/playlists/{pid}",
        json={"name": "  New Name  ", "description": "New description", "visibility": "shared"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["name"] == "New Name"
    assert body["description"] == "New description"
    assert body["visibility"] == "shared"
    with db_session(alice) as db:
        row = db.get(Playlist, pid)
        assert row is not None
        assert row.updated_at > old_time
    assert body["updated_at"].endswith("Z")


def test_cover_ids_and_duration_s(client_factory) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice, "Mix")
    pid = playlist["id"]
    settings = app_for(alice).state.settings
    rows = [
        (0, False, "ready", 100),
        (1, True, "ready", 200),
        (2, False, "ready", 25),
        (3, True, "pending", 300),
        (4, True, "ready", 50),
        (5, True, "ready", 70),
        (6, True, "ready", 30),
    ]
    with db_session(alice) as db:
        user = db.scalar(select(User).where(User.username == "alice"))
        assert user is not None
        for position, has_cover, status, duration in rows:
            track = create_track(
                db,
                settings,
                yid(position),
                title=f"Track {position}",
                status=status,
                with_file=False,
            )
            track.cover_id = track.youtube_id if has_cover else None
            track.duration_s = duration
            db.add(
                PlaylistTrack(
                    playlist_id=pid,
                    track_id=track.id,
                    position=position,
                    added_by=user.id,
                    added_at=utcnow(),
                )
            )
        db.commit()

    response = alice.get(f"/api/playlists/{pid}")

    assert response.status_code == 200
    body = response.json()
    assert body["track_count"] == 7
    assert body["duration_s"] == 475
    assert body["cover_youtube_ids"] == [yid(1), yid(3), yid(4), yid(5)]
    assert [entry["position"] for entry in body["entries"]] == list(range(7))
    assert all(entry["can_remove"] is True for entry in body["entries"])


def test_validation_errors(client_factory) -> None:
    alice = client_factory("alice")
    for payload in (
        {"name": ""},
        {"name": "   "},
        {"name": "x" * 101},
        {"name": "Valid", "description": "d" * 1001},
        {"name": "Valid", "visibility": "public"},
    ):
        response = alice.post("/api/playlists", json=payload)
        assert response.status_code == 422, payload
        assert response.json()["error"]["code"] == "validation_error", payload

    playlist = create_playlist(alice, "Valid")
    empty_name = alice.patch(f"/api/playlists/{playlist['id']}", json={"name": ""})
    assert empty_name.status_code == 422
    assert empty_name.json()["error"]["code"] == "validation_error"
    long_name = alice.patch(f"/api/playlists/{playlist['id']}", json={"name": "x" * 101})
    assert long_name.status_code == 422
    bad_visibility = alice.patch(f"/api/playlists/{playlist['id']}", json={"visibility": "public"})
    assert bad_visibility.status_code == 422


def test_delete_owner_removes_entries_and_follows(client_factory) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    playlist = create_playlist(alice, "Shared", "shared")
    pid = playlist["id"]
    settings = app_for(alice).state.settings
    with db_session(alice) as db:
        user = db.scalar(select(User).where(User.username == "alice"))
        assert user is not None
        track = create_track(db, settings, yid(1), with_file=False)
        db.add(
            PlaylistTrack(
                playlist_id=pid,
                track_id=track.id,
                position=0,
                added_by=user.id,
                added_at=utcnow(),
            )
        )
        db.commit()
    assert bob.put(f"/api/playlists/{pid}/follow").status_code == 204

    response = alice.delete(f"/api/playlists/{pid}")

    assert response.status_code == 204
    with db_session(alice) as db:
        assert db.get(Playlist, pid) is None
        assert db.scalars(select(PlaylistTrack).where(PlaylistTrack.playlist_id == pid)).all() == []
        assert db.scalars(select(PlaylistFollow).where(PlaylistFollow.playlist_id == pid)).all() == []
    assert bob.get(f"/api/playlists/{pid}").status_code == 404


def test_unknown_playlist_is_not_found(client_factory) -> None:
    alice = client_factory("alice")
    for method, url, kwargs in (
        ("get", "/api/playlists/999999", {}),
        ("patch", "/api/playlists/999999", {"json": {"name": "X"}}),
        ("delete", "/api/playlists/999999", {}),
        ("put", "/api/playlists/999999/follow", {}),
        ("delete", "/api/playlists/999999/follow", {}),
    ):
        response = getattr(alice, method)(url, **kwargs)
        assert response.status_code == 404, url
        assert response.json()["error"]["code"] == "playlist_not_found"
