"""Playlist import tests (task 029, SPEC §3.2, §3.3, appendix B "Import", decision 22)."""

import asyncio
from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from betterspotify.downloader import PlaylistEntry, PlaylistInfo
from betterspotify.models import Playlist, Track
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session

VIDEO_ID = "dQw4w9WgXcQ"
VIDEO_URL = f"https://www.youtube.com/watch?v={VIDEO_ID}"


def app_for(client: TestClient) -> FastAPI:
    """The client fixture's app is a FastAPI instance; starlette types TestClient.app as an ASGI callable."""
    return cast(FastAPI, client.app)


def yid(n: int) -> str:
    return f"pl{n:09d}"


def playlist_url(playlist_id: str) -> str:
    return f"https://www.youtube.com/playlist?list={playlist_id}"


def create_playlist(client: TestClient, name: str = "Playlist", visibility: str = "private") -> dict:
    response = client.post("/api/playlists", json={"name": name, "visibility": visibility})
    assert response.status_code == 201
    return cast(dict, response.json())


def playlist_detail(client: TestClient, playlist_id: int) -> dict:
    response = client.get(f"/api/playlists/{playlist_id}")
    assert response.status_code == 200
    return cast(dict, response.json())


def entry_youtube_ids(playlist: dict) -> list[str]:
    return [entry["track"]["youtube_id"] for entry in playlist["entries"]]


def four_entry_playlist(playlist_id: str, existing_track_id: str) -> PlaylistInfo:
    """One unavailable entry, one entry whose track is already in the library, two new ones."""
    return PlaylistInfo(
        playlist_id=playlist_id,
        title="My Mix",
        channel="Some Channel",
        entries=[
            PlaylistEntry(
                youtube_id=yid(1),
                title="[Private video]",
                duration_s=None,
                available=False,
                raw={"title": "[Private video]"},
            ),
            PlaylistEntry(
                youtube_id=existing_track_id,
                title="Existing Song",
                duration_s=100,
                available=True,
                raw={"title": "Existing Song", "channel": "Some Channel"},
            ),
            PlaylistEntry(
                youtube_id=yid(3),
                title="Artist X - Song Y (Official Video)",
                duration_s=200,
                available=True,
                raw={"title": "Artist X - Song Y (Official Video)", "channel": "Some Channel"},
            ),
            PlaylistEntry(
                youtube_id=yid(4),
                title="Song Z",
                duration_s=150,
                available=True,
                raw={"title": "Song Z", "channel": "Some Channel"},
            ),
        ],
    )


def test_playlist_import_creates_playlist_and_queued_job(admin_client: TestClient) -> None:
    playlist_id = "PLplaylist4entries"
    fake = FakeDownloader()
    fake.playlists[playlist_id] = four_entry_playlist(playlist_id, yid(2))
    app_for(admin_client).state.downloader = fake
    settings = app_for(admin_client).state.settings
    with db_session(admin_client) as db:
        create_track(db, settings, yid(2), title="Existing Song", status="ready", with_file=False)

    response = admin_client.post("/api/import", json={"url": playlist_url(playlist_id), "mode": "playlist"})

    assert response.status_code == 201
    job = response.json()
    assert job["type"] == "playlist"
    assert job["title"] == "My Mix"
    assert job["url"] == playlist_url(playlist_id)
    assert job["status"] == "queued"
    assert job["total"] == 4
    assert job["done"] == 1  # the reused item counts as done
    assert job["failed"] == 0
    assert job["skipped"] == 1
    assert job["playlist_id"] is not None
    assert [item["status"] for item in job["items"]] == ["skipped", "reused", "queued", "queued"]
    assert [item["position"] for item in job["items"]] == [0, 1, 2, 3]
    assert job["items"][0]["track_id"] is None
    assert job["items"][1]["track_id"] is not None

    playlist = playlist_detail(admin_client, job["playlist_id"])
    assert playlist["name"] == "My Mix"
    assert playlist["visibility"] == "private"
    assert playlist["track_count"] == 3
    assert entry_youtube_ids(playlist) == [yid(2), yid(3), yid(4)]

    with db_session(admin_client) as db:
        row = db.get(Playlist, job["playlist_id"])
        assert row is not None
        assert row.owner_id == job["user"]["id"]
        assert row.source_youtube_playlist_id == playlist_id
        track = db.scalar(select(Track).where(Track.youtube_id == yid(3)))
        assert track is not None
        assert track.needs_metadata is True
        assert track.status == "pending"
        assert track.title == "Song Y"
        assert track.artist.name == "Artist X"
        assert track.duration_s == 200
        assert track.source_title == "Artist X - Song Y (Official Video)"
        assert track.source_channel == "Some Channel"

    assert [call for call in fake.calls if call[0] == "video_info"] == []
    assert [call for call in fake.calls if call[0] == "playlist_info"] == [("playlist_info", playlist_id)]


def test_playlist_import_worker_completes_job(admin_client: TestClient) -> None:
    playlist_id = "PLplaylist4entries"
    fake = FakeDownloader()
    fake.playlists[playlist_id] = four_entry_playlist(playlist_id, yid(2))
    fake.videos[yid(3)] = fake_video(yid(3))
    fake.videos[yid(4)] = fake_video(yid(4))
    app_for(admin_client).state.downloader = fake
    settings = app_for(admin_client).state.settings
    with db_session(admin_client) as db:
        create_track(db, settings, yid(2), title="Existing Song", status="ready", with_file=False)

    job = admin_client.post("/api/import", json={"url": playlist_url(playlist_id), "mode": "playlist"}).json()
    asyncio.run(app_for(admin_client).state.worker.run_until_idle())

    response = admin_client.get(f"/api/import/jobs/{job['id']}")
    assert response.status_code == 200
    finished = response.json()
    assert finished["status"] == "done"
    assert finished["done"] == 3
    assert finished["failed"] == 0
    assert finished["skipped"] == 1
    assert finished["finished_at"] is not None
    assert [item["status"] for item in finished["items"]] == ["skipped", "reused", "done", "done"]
    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == yid(3)))
        assert track is not None
        assert track.status == "ready"


def test_playlist_entry_metadata_applied_after_download(admin_client: TestClient) -> None:
    playlist_id = "PLplaylist4entries"
    fake = FakeDownloader()
    fake.playlists[playlist_id] = PlaylistInfo(
        playlist_id=playlist_id,
        title="One Song",
        channel="Some Channel",
        entries=[
            PlaylistEntry(
                youtube_id=yid(3),
                title="Artist X - Song Y (Official Video)",
                duration_s=200,
                available=True,
                raw={"title": "Artist X - Song Y (Official Video)", "channel": "Some Channel"},
            )
        ],
    )
    fake.videos[yid(3)] = fake_video(yid(3), track="Song Y", artists=["Artist X"], album="Album Z")
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import", json={"url": playlist_url(playlist_id), "mode": "playlist"})
    assert response.status_code == 201
    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == yid(3)))
        assert track is not None
        assert track.needs_metadata is True
        assert track.album is None

    asyncio.run(app_for(admin_client).state.worker.run_until_idle())

    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == yid(3)))
        assert track is not None
        assert track.status == "ready"
        assert track.title == "Song Y"
        assert track.artist.name == "Artist X"
        assert track.album is not None
        assert track.album.title == "Album Z"
        assert track.needs_metadata is False


def test_track_without_needs_metadata_keeps_edited_title_on_retry(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake
    settings = app_for(admin_client).state.settings
    with db_session(admin_client) as db:
        track = create_track(
            db,
            settings,
            VIDEO_ID,
            title="Edited Title",
            artist="Keep Artist",
            status="failed",
            with_file=False,
        )
        assert track.needs_metadata is False

    response = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})
    assert response.status_code == 201
    assert response.json()["items"][0]["status"] == "queued"

    asyncio.run(app_for(admin_client).state.worker.run_until_idle())

    with db_session(admin_client) as db:
        refreshed = db.get(Track, track.id)
        assert refreshed is not None
        assert refreshed.status == "ready"
        assert refreshed.title == "Edited Title"
        assert refreshed.artist.name == "Keep Artist"
        assert refreshed.needs_metadata is False


def test_video_import_into_own_playlist_adds_track(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake
    playlist = create_playlist(admin_client)

    response = admin_client.post(
        "/api/import", json={"url": VIDEO_URL, "mode": "video", "playlist_id": playlist["id"]}
    )

    assert response.status_code == 201
    job = response.json()
    assert job["type"] == "video"
    assert job["playlist_id"] == playlist["id"]
    assert job["items"][0]["status"] == "queued"
    detail = playlist_detail(admin_client, playlist["id"])
    assert entry_youtube_ids(detail) == [VIDEO_ID]


def test_video_import_into_shared_playlist_of_other_user_is_forbidden(
    client_factory,
) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(alice).state.downloader = fake
    playlist = create_playlist(alice, visibility="shared")

    response = bob.post(
        "/api/import", json={"url": VIDEO_URL, "mode": "video", "playlist_id": playlist["id"]}
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "forbidden"
    assert bob.get("/api/import/jobs").json() == []
    assert fake.calls == []
    with db_session(bob) as db:
        assert db.scalars(select(Track).where(Track.youtube_id == VIDEO_ID)).all() == []
    assert playlist_detail(alice, playlist["id"])["entries"] == []


def test_video_import_into_private_playlist_of_other_user_is_not_found(client_factory) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(alice).state.downloader = fake
    playlist = create_playlist(alice, visibility="private")

    response = bob.post(
        "/api/import", json={"url": VIDEO_URL, "mode": "video", "playlist_id": playlist["id"]}
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "playlist_not_found"
    assert bob.get("/api/import/jobs").json() == []
    assert fake.calls == []
    with db_session(bob) as db:
        assert db.scalars(select(Track).where(Track.youtube_id == VIDEO_ID)).all() == []


def test_video_import_into_collaborative_playlist_added_by_collaborator(client_factory) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(alice).state.downloader = fake
    playlist = create_playlist(alice, visibility="collaborative")

    response = bob.post(
        "/api/import", json={"url": VIDEO_URL, "mode": "video", "playlist_id": playlist["id"]}
    )

    assert response.status_code == 201
    assert response.json()["playlist_id"] == playlist["id"]
    detail = playlist_detail(bob, playlist["id"])
    assert entry_youtube_ids(detail) == [VIDEO_ID]
    assert detail["entries"][0]["added_by"]["username"] == "bob"


def test_playlist_import_ignores_playlist_id(admin_client: TestClient) -> None:
    playlist_id = "PLplaylist4entries"
    fake = FakeDownloader()
    fake.playlists[playlist_id] = four_entry_playlist(playlist_id, yid(2))
    app_for(admin_client).state.downloader = fake
    settings = app_for(admin_client).state.settings
    with db_session(admin_client) as db:
        create_track(db, settings, yid(2), title="Existing Song", status="ready", with_file=False)
    target = create_playlist(admin_client, name="Target")

    response = admin_client.post(
        "/api/import",
        json={"url": playlist_url(playlist_id), "mode": "playlist", "playlist_id": target["id"]},
    )

    assert response.status_code == 201
    job = response.json()
    assert job["playlist_id"] is not None
    assert job["playlist_id"] != target["id"]
    assert playlist_detail(admin_client, target["id"])["entries"] == []


def test_playlist_import_limits_to_500_entries(admin_client: TestClient) -> None:
    playlist_id = "PLplaylist501entries"
    fake = FakeDownloader()
    fake.playlists[playlist_id] = PlaylistInfo(
        playlist_id=playlist_id,
        title="Many Songs",
        channel="Some Channel",
        entries=[
            PlaylistEntry(
                youtube_id=f"song{n:08d}",
                title=f"Song {n}",
                duration_s=100,
                available=True,
                raw={"title": f"Song {n}", "channel": "Some Channel"},
            )
            for n in range(501)
        ],
    )
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import", json={"url": playlist_url(playlist_id), "mode": "playlist"})

    assert response.status_code == 201
    job = response.json()
    assert job["total"] == 500
    assert len(job["items"]) == 500


def test_playlist_import_handles_duplicate_new_entries(admin_client: TestClient) -> None:
    playlist_id = "PLplaylistduplicates"
    duplicate_id = yid(7)
    fake = FakeDownloader()
    fake.playlists[playlist_id] = PlaylistInfo(
        playlist_id=playlist_id,
        title="Duplicates",
        channel="Some Channel",
        entries=[
            PlaylistEntry(
                youtube_id=duplicate_id,
                title="Artist X - Song Y",
                duration_s=200,
                available=True,
                raw={"title": "Artist X - Song Y", "channel": "Some Channel"},
            ),
            PlaylistEntry(
                youtube_id=duplicate_id,
                title="Artist X - Song Y",
                duration_s=200,
                available=True,
                raw={"title": "Artist X - Song Y", "channel": "Some Channel"},
            ),
        ],
    )
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import", json={"url": playlist_url(playlist_id), "mode": "playlist"})

    assert response.status_code == 201
    job = response.json()
    assert job["total"] == 2
    assert [item["status"] for item in job["items"]] == ["queued", "reused"]
    playlist = playlist_detail(admin_client, job["playlist_id"])
    assert playlist["track_count"] == 1
    assert entry_youtube_ids(playlist) == [duplicate_id]
    with db_session(admin_client) as db:
        tracks = db.scalars(select(Track).where(Track.youtube_id == duplicate_id)).all()
        assert len(tracks) == 1


def test_playlist_entry_fallbacks_use_entry_title_and_playlist_channel(admin_client: TestClient) -> None:
    playlist_id = "PLplaylistfallback"
    fake = FakeDownloader()
    fake.playlists[playlist_id] = PlaylistInfo(
        playlist_id=playlist_id,
        title="Fallback Playlist",
        channel="Some Channel",
        entries=[
            PlaylistEntry(
                youtube_id=yid(8),
                title="Song Z",
                duration_s=150,
                available=True,
                raw={"id": yid(8)},
            )
        ],
    )
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import", json={"url": playlist_url(playlist_id), "mode": "playlist"})

    assert response.status_code == 201
    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == yid(8)))
        assert track is not None
        assert track.title == "Song Z"
        assert track.artist.name == "Some Channel"
        assert track.needs_metadata is True
