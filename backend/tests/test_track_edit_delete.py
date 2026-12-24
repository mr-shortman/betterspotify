"""Track metadata editing and deletion tests."""

from collections.abc import Iterator
from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from homejam import catalog, paths
from homejam.events import Event
from homejam.models import (
    Album,
    Artist,
    ImportJob,
    ImportJobItem,
    Like,
    PlayHistory,
    Playlist,
    PlaylistTrack,
    Track,
    User,
    utcnow,
)
from tests.helpers import create_track


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


@pytest.fixture
def db(client: TestClient) -> Iterator[Session]:
    with app_for(client).state.sessionmaker() as session:
        yield session


def yid(n: int) -> str:
    return f"ed{n:09d}"


class EventRecorder:
    def __init__(self) -> None:
        self.events: list[Event] = []

    def publish(self, event: Event) -> None:
        self.events.append(event)


def admin_id(db: Session) -> int:
    user = db.scalar(select(User).where(User.username == "admin"))
    assert user is not None
    return user.id


def test_patch_title_changes_only_title_and_updates_fts(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, yid(1), title="Old Title", artist="Artist", album="Album")
    recorder = EventRecorder()
    app_for(admin_client).state.events = recorder

    response = admin_client.patch(f"/api/tracks/{track.id}", json={"title": "New Title"})

    assert response.status_code == 200
    body = response.json()
    assert body["title"] == "New Title"
    assert body["artist"]["name"] == "Artist"
    assert body["album"]["title"] == "Album"
    db.expire_all()
    assert db.get(Track, track.id).title == "New Title"  # type: ignore[union-attr]
    assert catalog.search_track_ids(db, 1, "New", 10) == [track.id]
    assert catalog.search_track_ids(db, 1, "Old", 10) == []
    assert [item["id"] for item in admin_client.get("/api/tracks?query=New").json()["items"]] == [track.id]
    assert admin_client.get("/api/tracks?query=Old").json()["items"] == []
    assert recorder.events == [
        Event(
            type="track",
            data={
                "id": track.id,
                "youtube_id": track.youtube_id,
                "status": "ready",
                "cover_id": track.cover_id,
                "cover_color": None,
            },
        )
    ]


def test_patch_artist_moves_album_and_deletes_old_orphans(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, yid(1), title="Song", artist="Old", album="Alb")
    old_artist_id = track.artist_id
    old_album_id = track.album_id
    assert old_album_id is not None

    response = admin_client.patch(f"/api/tracks/{track.id}", json={"artist": "Other"})

    assert response.status_code == 200
    body = response.json()
    assert body["artist"]["name"] == "Other"
    assert body["album"]["title"] == "Alb"
    db.expire_all()
    updated = db.get(Track, track.id)
    assert updated is not None
    assert updated.artist.name == "Other"
    assert updated.album is not None
    assert updated.album.title == "Alb"
    assert updated.album.artist_id == updated.artist_id
    assert updated.artist_id != old_artist_id
    assert db.get(Artist, old_artist_id) is None
    assert db.get(Album, old_album_id) is None


def test_patch_album_removal_and_new_album_with_year(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, yid(1), title="Song", artist="Artist", album="OldAlbum")

    null_response = admin_client.patch(f"/api/tracks/{track.id}", json={"album": None})
    assert null_response.status_code == 200
    assert null_response.json()["album"] is None
    db.expire_all()
    assert db.get(Track, track.id).album_id is None  # type: ignore[union-attr]

    new_response = admin_client.patch(f"/api/tracks/{track.id}", json={"album": "X", "year": 1999})
    assert new_response.status_code == 200
    body = new_response.json()
    assert body["album"]["title"] == "X"
    assert body["year"] == 1999
    db.expire_all()
    updated = db.get(Track, track.id)
    assert updated is not None
    assert updated.album is not None
    assert updated.album.title == "X"
    assert updated.album.year == 1999
    assert updated.year == 1999

    empty_response = admin_client.patch(f"/api/tracks/{track.id}", json={"album": ""})
    assert empty_response.status_code == 200
    assert empty_response.json()["album"] is None


def test_patch_rejects_invalid_values(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, yid(1))

    for payload in (
        {"title": "  "},
        {"artist": "   "},
        {"artist": "!!!"},
        {"album": "---"},
        {"year": 1800},
        {"year": 2200},
        {"title": "x" * 201},
    ):
        response = admin_client.patch(f"/api/tracks/{track.id}", json=payload)
        assert response.status_code == 422, payload
        assert response.json()["error"]["code"] == "validation_error", payload


def test_non_importer_may_patch(admin_client: TestClient, client_factory, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    bob_client = client_factory("bob")
    track = create_track(db, settings, yid(1), added_by=admin_id(db))

    response = bob_client.patch(f"/api/tracks/{track.id}", json={"title": "Edited by Bob"})

    assert response.status_code == 200
    assert response.json()["title"] == "Edited by Bob"


def test_delete_permissions(admin_client: TestClient, client_factory, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    bob_client = client_factory("bob")
    admin_user_id = admin_id(db)
    bob = db.scalar(select(User).where(User.username == "bob"))
    assert bob is not None

    admin_track = create_track(db, settings, yid(1), added_by=admin_user_id)
    bob_track = create_track(db, settings, yid(2), added_by=bob.id)
    another_bob_track = create_track(db, settings, yid(3), added_by=bob.id)

    forbidden = bob_client.delete(f"/api/tracks/{admin_track.id}")
    assert forbidden.status_code == 403
    assert forbidden.json()["error"]["code"] == "forbidden"

    assert bob_client.delete(f"/api/tracks/{bob_track.id}").status_code == 204
    assert admin_client.delete(f"/api/tracks/{another_bob_track.id}").status_code == 204


def test_delete_removes_files_relations_index_and_orphans(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    user_id = admin_id(db)
    track = create_track(
        db,
        settings,
        "abcdefghijk",
        title="Delete Me",
        artist="Unique Artist",
        album="Unique Album",
        added_by=user_id,
    )
    assert track.file_path is not None
    audio_path = paths.absolute(settings, track.file_path)
    cover_600 = paths.absolute(settings, paths.cover_rel_path(track.youtube_id, 600))
    cover_120 = paths.absolute(settings, paths.cover_rel_path(track.youtube_id, 120))
    assert audio_path.exists() and cover_600.exists() and cover_120.exists()
    playlist = Playlist(
        owner_id=user_id,
        name="Playlist",
        description="",
        visibility="private",
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    db.add(playlist)
    db.flush()
    db.add(
        PlaylistTrack(
            playlist_id=playlist.id,
            track_id=track.id,
            position=0,
            added_by=user_id,
            added_at=utcnow(),
        )
    )
    db.add(Like(user_id=user_id, track_id=track.id, created_at=utcnow()))
    db.add(PlayHistory(user_id=user_id, track_id=track.id, played_at=utcnow(), played_ms=30000))
    job = ImportJob(
        user_id=user_id,
        url="https://youtu.be/abcdefghijk",
        type="video",
        title="Delete Me",
        status="done",
        total=1,
        done=1,
        failed=0,
        skipped=0,
        created_at=utcnow(),
    )
    db.add(job)
    db.flush()
    item = ImportJobItem(
        job_id=job.id,
        position=0,
        youtube_id=track.youtube_id,
        title=track.title,
        track_id=track.id,
        status="done",
        progress=1.0,
        attempts=1,
    )
    db.add(item)
    db.commit()

    track_id = track.id
    artist_id = track.artist_id
    album_id = track.album_id
    item_id = item.id
    item_job_id = job.id
    recorder = EventRecorder()
    app_for(admin_client).state.events = recorder

    response = admin_client.delete(f"/api/tracks/{track_id}")

    assert response.status_code == 204
    assert not audio_path.exists()
    assert not cover_600.exists()
    assert not cover_120.exists()
    db.expire_all()
    assert db.get(Track, track_id) is None
    assert db.get(Artist, artist_id) is None
    assert album_id is not None
    assert db.get(Album, album_id) is None
    assert (
        db.scalar(
            select(PlaylistTrack).where(
                PlaylistTrack.playlist_id == playlist.id, PlaylistTrack.track_id == track_id
            )
        )
        is None
    )
    assert db.scalar(select(Like).where(Like.track_id == track_id)) is None
    assert db.scalar(select(PlayHistory).where(PlayHistory.track_id == track_id)) is None
    item_after = db.get(ImportJobItem, item_id)
    assert item_after is not None
    assert item_after.track_id is None
    assert item_after.job_id == item_job_id
    assert catalog.search_track_ids(db, 1, "Delete", 10) == []
    assert recorder.events == [
        Event(
            type="track",
            data={"id": track_id, "youtube_id": "abcdefghijk", "status": "deleted"},
        )
    ]


def test_delete_busy_track_and_pending_with_queued_item(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    user_id = admin_id(db)
    busy = create_track(db, settings, yid(1), status="downloading", with_file=False)

    busy_response = admin_client.delete(f"/api/tracks/{busy.id}")
    assert busy_response.status_code == 409
    assert busy_response.json()["error"]["code"] == "track_busy"

    pending = create_track(db, settings, yid(2), status="pending", with_file=False)
    job = ImportJob(
        user_id=user_id,
        url="https://youtu.be/" + pending.youtube_id,
        type="video",
        title="Pending",
        status="queued",
        total=1,
        done=0,
        failed=0,
        skipped=0,
        created_at=utcnow(),
    )
    db.add(job)
    db.flush()
    item = ImportJobItem(
        job_id=job.id,
        position=0,
        youtube_id=pending.youtube_id,
        title=pending.title,
        track_id=pending.id,
        status="queued",
        progress=0.0,
        attempts=0,
    )
    db.add(item)
    db.commit()
    item_id = item.id
    job_id = job.id
    pending_id = pending.id

    response = admin_client.delete(f"/api/tracks/{pending_id}")

    assert response.status_code == 204
    db.expire_all()
    item_after = db.get(ImportJobItem, item_id)
    job_after = db.get(ImportJob, job_id)
    assert item_after is not None
    assert item_after.status == "skipped"
    assert item_after.track_id is None
    assert job_after is not None
    assert job_after.status == "failed"
    assert job_after.skipped == 1
    assert job_after.finished_at is not None
    assert db.get(Track, pending_id) is None
