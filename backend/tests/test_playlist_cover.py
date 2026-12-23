"""Custom playlist cover tests."""

from pathlib import Path
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from betterspotify import paths
from tests.media_helpers import image_size, make_image

MAX_COVER_BYTES = 5 * 1024 * 1024


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def create_playlist(
    client: TestClient,
    name: str = "Playlist",
    visibility: str = "private",
) -> dict[str, Any]:
    response = client.post("/api/playlists", json={"name": name, "visibility": visibility})
    assert response.status_code == 201
    return cast(dict[str, Any], response.json())


def cover_file(client: TestClient, playlist_id: int) -> Path:
    settings = app_for(client).state.settings
    return paths.absolute(settings, paths.playlist_cover_rel_path(playlist_id))


def upload(client: TestClient, playlist_id: int, name: str, data: bytes, content_type: str):
    return client.put(
        f"/api/playlists/{playlist_id}/cover",
        files={"file": (name, data, content_type)},
    )


def png_bytes(tmp_path: Path, width: int, height: int) -> bytes:
    path = make_image(tmp_path / f"src_{width}x{height}.png", width, height)
    return path.read_bytes()


def test_upload_png_becomes_600px_jpeg(client_factory, tmp_path: Path) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)
    data = png_bytes(tmp_path, 800, 400)

    response = upload(alice, playlist["id"], "cover.png", data, "image/png")

    assert response.status_code == 200
    body = response.json()
    assert body["has_custom_cover"] is True
    stored = cover_file(alice, playlist["id"])
    assert stored.is_file()
    assert image_size(stored) == (600, 600)
    cover = alice.get(f"/api/playlists/{playlist['id']}/cover")
    assert cover.headers["cache-control"] == "private, no-store"


def test_upload_rejects_non_image_despite_png_name(client_factory, tmp_path: Path) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)

    response = upload(alice, playlist["id"], "x.png", b"this is not an image", "image/png")

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_image"
    assert not cover_file(alice, playlist["id"]).exists()


def test_upload_rejects_too_large(client_factory) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)

    response = upload(alice, playlist["id"], "big.png", b"\x00" * (MAX_COVER_BYTES + 1), "image/png")

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "too_large"


def test_upload_accepts_exactly_5mb_prefix_of_jpeg_magic(client_factory, tmp_path: Path) -> None:
    """5 MB exactly is allowed: the size check passes and the magic check then rejects it."""
    alice = client_factory("alice")
    playlist = create_playlist(alice)
    data = b"\xff\xd8\xff" + b"\x00" * (MAX_COVER_BYTES - 3)

    response = upload(alice, playlist["id"], "cover.jpg", data, "image/jpeg")

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_image"


def test_upload_permission_matrix(client_factory, tmp_path: Path) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    data = png_bytes(tmp_path, 120, 120)

    collaborative = create_playlist(alice, "Collab", "collaborative")
    response = upload(bob, collaborative["id"], "cover.png", data, "image/png")
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "forbidden"

    private = create_playlist(alice, "Private", "private")
    for method in ("get", "delete"):
        response = getattr(bob, method)(f"/api/playlists/{private['id']}/cover")
        assert response.status_code == 404, method
        assert response.json()["error"]["code"] == "playlist_not_found"
    response = upload(bob, private["id"], "cover.png", data, "image/png")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "playlist_not_found"


def test_get_returns_jpeg_for_visible_playlist(client_factory, tmp_path: Path) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    playlist = create_playlist(alice, "Shared", "shared")
    upload(alice, playlist["id"], "cover.png", png_bytes(tmp_path, 64, 64), "image/png")

    response = bob.get(f"/api/playlists/{playlist['id']}/cover")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("image/jpeg")
    assert response.headers["cache-control"] == "private, no-cache"


def test_get_without_cover_is_404(client_factory) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)

    response = alice.get(f"/api/playlists/{playlist['id']}/cover")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "cover_not_found"


def test_delete_cover_removes_file_and_flag(client_factory, tmp_path: Path) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)
    upload(alice, playlist["id"], "cover.png", png_bytes(tmp_path, 64, 64), "image/png")

    response = alice.delete(f"/api/playlists/{playlist['id']}/cover")

    assert response.status_code == 204
    assert not cover_file(alice, playlist["id"]).exists()
    detail = alice.get(f"/api/playlists/{playlist['id']}")
    assert detail.json()["has_custom_cover"] is False


def test_delete_playlist_removes_cover_file(client_factory, tmp_path: Path) -> None:
    alice = client_factory("alice")
    playlist = create_playlist(alice)
    upload(alice, playlist["id"], "cover.png", png_bytes(tmp_path, 64, 64), "image/png")

    response = alice.delete(f"/api/playlists/{playlist['id']}")

    assert response.status_code == 204
    assert not cover_file(alice, playlist["id"]).exists()
