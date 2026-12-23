"""Track list, detail, streaming and cover tests."""

import base64
import logging
from collections.abc import Iterator
from datetime import timedelta
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from homejam import paths
from homejam.models import Album, Artist, Like, User, utcnow
from tests.helpers import create_track
from tests.media_helpers import image_size


def app_for(client: TestClient) -> FastAPI:
    """The client fixture's app is a FastAPI instance; starlette types TestClient.app as an ASGI callable."""
    return cast(FastAPI, client.app)


@pytest.fixture
def db(client: TestClient) -> Iterator[Session]:
    with app_for(client).state.sessionmaker() as session:
        yield session


def yid(n: int) -> str:
    """An 11-character YouTube-style id, unique per `n`."""
    return f"yt{n:09d}"


def test_default_list_is_newest_first(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    now = utcnow()
    older = create_track(db, settings, yid(1), title="Old", added_at=now - timedelta(minutes=10))
    middle = create_track(db, settings, yid(2), title="Middle", added_at=now - timedelta(minutes=5))
    newest = create_track(db, settings, yid(3), title="Newest", added_at=now)

    response = admin_client.get("/api/tracks")

    assert response.status_code == 200
    body = response.json()
    assert [item["id"] for item in body["items"]] == [newest.id, middle.id, older.id]
    assert body["next_cursor"] is None


def test_ties_are_broken_by_id(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    same = utcnow()
    first = create_track(db, settings, yid(1), added_at=same)
    second = create_track(db, settings, yid(2), added_at=same)

    response = admin_client.get("/api/tracks")

    assert [item["id"] for item in response.json()["items"]] == [second.id, first.id]


def test_sort_title_is_case_insensitive(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    create_track(db, settings, yid(1), title="Zebra")
    create_track(db, settings, yid(2), title="apple")

    response = admin_client.get("/api/tracks?sort=title")

    assert [item["title"] for item in response.json()["items"]] == ["apple", "Zebra"]


def test_sort_artist_desc(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    create_track(db, settings, yid(1), title="A", artist="Alice")
    create_track(db, settings, yid(2), title="B", artist="Bob")

    response = admin_client.get("/api/tracks?sort=artist&order=desc")

    assert [item["artist"]["name"] for item in response.json()["items"]] == ["Bob", "Alice"]


def test_sort_album_puts_nulls_last(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    without = create_track(db, settings, yid(1), title="No album")
    create_track(db, settings, yid(2), title="Zebra album", album="Zebra Hits")
    create_track(db, settings, yid(3), title="Alpha album", album="Alpha Hits")

    response = admin_client.get("/api/tracks?sort=album")

    albums = [item["album"]["title"] if item["album"] else None for item in response.json()["items"]]
    assert albums == ["Alpha Hits", "Zebra Hits", None]
    assert without.id in {item["id"] for item in response.json()["items"]}


def test_sort_duration_puts_nulls_last(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    none_track = create_track(db, settings, yid(1))
    long_track = create_track(db, settings, yid(2))
    short_track = create_track(db, settings, yid(3))
    long_track.duration_s = 200
    short_track.duration_s = 100
    db.commit()

    response = admin_client.get("/api/tracks?sort=duration")

    assert [item["id"] for item in response.json()["items"]] == [short_track.id, long_track.id, none_track.id]


def test_sort_album_desc_puts_nulls_last(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    create_track(db, settings, yid(1), title="No album")
    create_track(db, settings, yid(2), title="Zebra album", album="Zebra Hits")
    create_track(db, settings, yid(3), title="Alpha album", album="Alpha Hits")

    response = admin_client.get("/api/tracks?sort=album&order=desc")

    albums = [item["album"]["title"] if item["album"] else None for item in response.json()["items"]]
    assert albums == ["Zebra Hits", "Alpha Hits", None]


def test_sort_duration_desc_puts_nulls_last(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    none_track = create_track(db, settings, yid(1))
    long_track = create_track(db, settings, yid(2))
    short_track = create_track(db, settings, yid(3))
    long_track.duration_s = 200
    short_track.duration_s = 100
    db.commit()

    response = admin_client.get("/api/tracks?sort=duration&order=desc")

    assert [item["id"] for item in response.json()["items"]] == [long_track.id, short_track.id, none_track.id]


def test_limit_pages_through_all_tracks(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    created = [create_track(db, settings, yid(i)) for i in range(1, 6)]

    collected: list[int] = []
    page_sizes: list[int] = []
    cursor: str | None = None
    for _ in range(10):
        url = "/api/tracks?limit=2"
        if cursor is not None:
            url += f"&cursor={cursor}"
        response = admin_client.get(url)
        assert response.status_code == 200
        body = response.json()
        page_sizes.append(len(body["items"]))
        collected.extend(item["id"] for item in body["items"])
        cursor = body["next_cursor"]
        if cursor is None:
            break

    assert page_sizes == [2, 2, 1]
    assert len(collected) == 5
    assert len(set(collected)) == 5
    assert set(collected) == {track.id for track in created}


def test_cursor_is_base64_of_the_offset(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    for i in range(1, 4):
        create_track(db, settings, yid(i))

    body = admin_client.get("/api/tracks?limit=2").json()

    assert base64.urlsafe_b64decode(body["next_cursor"]).decode() == "2"


def test_broken_cursor_is_rejected(admin_client: TestClient) -> None:
    response = admin_client.get("/api/tracks?cursor=%%%")

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "bad_request"


def test_cursor_out_of_range_is_rejected(admin_client: TestClient) -> None:
    huge = base64.urlsafe_b64encode(b"999999999999999999999999999999").decode()

    response = admin_client.get(f"/api/tracks?cursor={huge}")

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "bad_request"


def test_added_by_me(admin_client: TestClient, client_factory, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    alice_client = client_factory("alice")
    alice = db.scalar(select(User).where(User.username == "alice"))
    assert alice is not None
    mine = create_track(db, settings, yid(1), title="Mine", added_by=alice.id)
    create_track(db, settings, yid(2), title="Theirs")

    response = alice_client.get("/api/tracks?added_by=me")

    assert [item["id"] for item in response.json()["items"]] == [mine.id]


def test_status_ready_hides_pending(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    ready = create_track(db, settings, yid(1), status="ready")
    pending = create_track(db, settings, yid(2), status="pending", with_file=False)

    default_body = admin_client.get("/api/tracks").json()
    assert {item["id"] for item in default_body["items"]} == {ready.id, pending.id}

    ready_body = admin_client.get("/api/tracks?status=ready").json()
    assert [item["id"] for item in ready_body["items"]] == [ready.id]


def test_artist_and_album_filters(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    with_album = create_track(db, settings, yid(1), artist="Alice", album="Greatest Hits")
    create_track(db, settings, yid(2), artist="Bob")
    alice = db.scalar(select(Artist).where(Artist.name == "Alice"))
    album = db.scalar(select(Album).where(Album.title == "Greatest Hits"))
    assert alice is not None
    assert album is not None

    by_artist = admin_client.get(f"/api/tracks?artist_id={alice.id}").json()
    assert [item["id"] for item in by_artist["items"]] == [with_album.id]

    by_album = admin_client.get(f"/api/tracks?album_id={album.id}").json()
    assert [item["id"] for item in by_album["items"]] == [with_album.id]


def test_query_finds_prefix_matches(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    halo = create_track(db, settings, yid(1), title="Halo")
    create_track(db, settings, yid(2), title="Hello")

    response = admin_client.get("/api/tracks?query=hal")

    assert [item["id"] for item in response.json()["items"]] == [halo.id]


def test_query_allows_typos_only_without_an_exact_hit(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    radiohead = create_track(db, settings, yid(1), title="Radiohead")
    typo = create_track(db, settings, yid(2), title="Radoihead")

    near = admin_client.get("/api/tracks?query=radiohaed").json()
    exact = admin_client.get("/api/tracks?query=radoihead").json()

    assert [item["id"] for item in near["items"]] == [radiohead.id]
    assert [item["id"] for item in exact["items"]] == [typo.id]


def test_ids_returns_existing_tracks_in_order(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    first = create_track(db, settings, yid(1))
    second = create_track(db, settings, yid(2))
    third = create_track(db, settings, yid(3))

    response = admin_client.get(f"/api/tracks?ids={third.id},{first.id},99999")

    body = response.json()
    assert [item["id"] for item in body["items"]] == [third.id, first.id]
    assert body["next_cursor"] is None
    assert second.id not in {item["id"] for item in body["items"]}


def test_ids_validation(admin_client: TestClient) -> None:
    response = admin_client.get("/api/tracks?ids=1,abc")
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"

    too_many = ",".join(str(i) for i in range(1, 1002))
    response = admin_client.get(f"/api/tracks?ids={too_many}")
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_out_of_range_integers_are_rejected(admin_client: TestClient) -> None:
    huge = "999999999999999999999999999999"

    for url in (
        f"/api/tracks?ids={huge}",
        f"/api/tracks?artist_id={huge}",
        f"/api/tracks?album_id={huge}",
        f"/api/tracks/{huge}",
        f"/api/tracks/{huge}/stream",
    ):
        response = admin_client.get(url)
        assert response.status_code == 422, url
        assert response.json()["error"]["code"] == "validation_error", url


def test_liked_flag_per_user(admin_client: TestClient, client_factory, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    bob_client = client_factory("bob")
    bob = db.scalar(select(User).where(User.username == "bob"))
    assert bob is not None
    liked_track = create_track(db, settings, yid(1))
    other_track = create_track(db, settings, yid(2))
    db.add(Like(user_id=bob.id, track_id=liked_track.id, created_at=utcnow()))
    db.commit()

    bob_items = {item["id"]: item for item in bob_client.get("/api/tracks").json()["items"]}
    assert bob_items[liked_track.id]["liked"] is True
    assert bob_items[other_track.id]["liked"] is False

    admin_items = {item["id"]: item for item in admin_client.get("/api/tracks").json()["items"]}
    assert all(item["liked"] is False for item in admin_items.values())


def test_can_delete_for_importer_and_admin(admin_client: TestClient, client_factory, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    bob_client = client_factory("bob")
    bob = db.scalar(select(User).where(User.username == "bob"))
    admin = db.scalar(select(User).where(User.username == "admin"))
    assert bob is not None
    assert admin is not None
    admin_import = create_track(db, settings, yid(1), added_by=admin.id)
    bob_import = create_track(db, settings, yid(2), added_by=bob.id)
    orphan = create_track(db, settings, yid(3))

    bob_items = {item["id"]: item for item in bob_client.get("/api/tracks").json()["items"]}
    assert bob_items[admin_import.id]["can_delete"] is False
    assert bob_items[bob_import.id]["can_delete"] is True
    assert bob_items[orphan.id]["can_delete"] is False

    admin_items = {item["id"]: item for item in admin_client.get("/api/tracks").json()["items"]}
    assert all(item["can_delete"] is True for item in admin_items.values())


def test_track_detail(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, "dQw4w9WgXcQ", title="Halo", artist="Alice", album="Greatest Hits")

    response = admin_client.get(f"/api/tracks/{track.id}")

    assert response.status_code == 200
    body = response.json()
    assert body["id"] == track.id
    assert body["youtube_id"] == "dQw4w9WgXcQ"
    assert body["title"] == "Halo"
    assert body["artist"]["name"] == "Alice"
    assert body["album"]["title"] == "Greatest Hits"
    assert body["status"] == "ready"
    assert body["has_cover"] is True
    assert body["liked"] is False
    assert body["can_delete"] is True
    assert body["added_by"] is None
    assert body["added_at"].endswith("Z")

    missing = admin_client.get("/api/tracks/999999")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "track_not_found"


def test_stream_ready_track(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, yid(1))

    response = admin_client.get(f"/api/tracks/{track.id}/stream")

    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mp4"
    assert response.headers["accept-ranges"] == "bytes"
    assert response.headers["cache-control"] == "private, max-age=31536000, immutable"
    assert len(response.content) > 0


def test_files_are_sent_without_a_database_connection(
    admin_client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A player reads a song for minutes. With a connection each, a few of them would stop the server."""
    app = app_for(admin_client)
    track = create_track(db, app.state.settings, yid(1))
    db.close()
    in_use: list[int] = []
    send = FileResponse.__call__

    async def watched(self: FileResponse, *args: Any) -> None:
        in_use.append(app.state.engine.pool.checkedout())
        await send(self, *args)

    monkeypatch.setattr(FileResponse, "__call__", watched)
    assert admin_client.get(f"/api/tracks/{track.id}/stream").status_code == 200
    assert admin_client.get(f"/api/covers/{yid(1)}").status_code == 200
    assert in_use == [0, 0]


def test_stream_range_request(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, yid(1))
    full = admin_client.get(f"/api/tracks/{track.id}/stream")
    size = len(full.content)

    response = admin_client.get(f"/api/tracks/{track.id}/stream", headers={"Range": "bytes=0-99"})

    assert response.status_code == 206
    assert len(response.content) == 100
    assert response.headers["content-range"] == f"bytes 0-99/{size}"
    assert response.headers["content-type"] == "audio/mp4"
    assert response.content == full.content[:100]


def test_stream_pending_track(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, yid(1), status="pending", with_file=False)

    response = admin_client.get(f"/api/tracks/{track.id}/stream")

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "track_not_ready"


def test_stream_unknown_track(admin_client: TestClient) -> None:
    response = admin_client.get("/api/tracks/999999/stream")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "track_not_found"


def test_stream_missing_file(admin_client: TestClient, db: Session, caplog: pytest.LogCaptureFixture) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, yid(1))
    assert track.file_path is not None
    paths.absolute(settings, track.file_path).unlink()

    with caplog.at_level(logging.ERROR, logger="homejam.api.tracks"):
        response = admin_client.get(f"/api/tracks/{track.id}/stream")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "track_not_found"
    assert caplog.records


def test_cover_sizes(admin_client: TestClient, db: Session, tmp_path) -> None:
    settings = app_for(admin_client).state.settings
    create_track(db, settings, "abcdefghijk")

    for size in (120, 600):
        response = admin_client.get(f"/api/covers/abcdefghijk?size={size}")
        assert response.status_code == 200
        assert response.headers["content-type"] == "image/jpeg"
        assert response.headers["cache-control"] == "private, max-age=86400"
        image_path = tmp_path / f"cover-{size}.jpg"
        image_path.write_bytes(response.content)
        assert image_size(image_path) == (size, size)

    default = admin_client.get("/api/covers/abcdefghijk")
    assert default.status_code == 200
    image_path = tmp_path / "cover-default.jpg"
    image_path.write_bytes(default.content)
    assert image_size(image_path) == (600, 600)


def test_cover_missing(admin_client: TestClient) -> None:
    response = admin_client.get("/api/covers/zzzzzzzzzzz")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "cover_not_found"


def test_cover_rejects_path_tricks_and_wrong_lengths(admin_client: TestClient) -> None:
    for youtube_id in ("..%2F..%2Fx", "short", "this_id_is_too_long"):
        response = admin_client.get(f"/api/covers/{youtube_id}")
        assert response.status_code == 404


def test_cover_invalid_size(admin_client: TestClient) -> None:
    response = admin_client.get("/api/covers/abcdefghijk?size=300")

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_limit_bounds(admin_client: TestClient) -> None:
    assert admin_client.get("/api/tracks?limit=0").status_code == 422
    assert admin_client.get("/api/tracks?limit=201").status_code == 422


def test_endpoints_require_login(client: TestClient) -> None:
    for url in ("/api/tracks", "/api/tracks/1", "/api/tracks/1/stream", "/api/covers/abcdefghijk"):
        response = client.get(url)
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "not_authenticated"
