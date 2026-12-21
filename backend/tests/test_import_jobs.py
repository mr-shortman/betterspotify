"""Import job creation tests (task 011, SPEC §3.2, appendix A job rules, appendix B "Import")."""

import asyncio
from collections.abc import Callable
from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.catalog import get_or_create_artist, search_track_ids
from betterspotify.events import Event
from betterspotify.importer import refresh_job
from betterspotify.models import ImportJob, ImportJobItem, Track, utcnow
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_user, db_session

VIDEO_ID = "dQw4w9WgXcQ"
VIDEO_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
PLAYLIST_ID = "PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG"


def app_for(client: TestClient) -> FastAPI:
    """The client fixture's app is a FastAPI instance; starlette types TestClient.app as an ASGI callable."""
    return cast(FastAPI, client.app)


def add_track(
    db: Session,
    youtube_id: str,
    status: str = "ready",
    error_code: str | None = None,
    error: str | None = None,
) -> Track:
    artist = get_or_create_artist(db, "Existing Artist")
    track = Track(
        youtube_id=youtube_id,
        title="Existing",
        artist=artist,
        status=status,
        error_code=error_code,
        error=error,
        source_title="Existing",
        source_channel="Existing Artist",
        added_at=utcnow(),
    )
    db.add(track)
    db.commit()
    return track


class EventRecorder:
    """Stands in for `app.state.events`: records what the endpoint publishes (read per request)."""

    def __init__(self) -> None:
        self.events: list[Event] = []

    def publish(self, event: Event) -> None:
        self.events.append(event)


def test_new_video_creates_queued_job_and_pending_track(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})

    assert response.status_code == 201
    job = response.json()
    assert job["status"] == "queued"
    assert job["type"] == "video"
    assert job["url"] == VIDEO_URL
    assert job["title"] == "Fake Song"
    assert job["total"] == 1
    assert job["done"] == 0
    assert job["failed"] == 0
    assert job["skipped"] == 0
    assert job["playlist_id"] is None
    assert job["finished_at"] is None
    item = job["items"][0]
    assert item["status"] == "queued"
    assert item["position"] == 0
    assert item["youtube_id"] == VIDEO_ID
    assert item["title"] == "Fake Song"
    assert item["track_id"] is not None
    assert item["attempts"] == 0
    assert item["progress"] == 0

    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == VIDEO_ID))
        assert track is not None
        assert track.status == "pending"
        assert track.title == "Fake Song"
        assert track.artist.name == "Fake Artist"
        assert track.album is None
        assert track.year is None
        assert track.duration_s == 3
        assert track.source_title == "Fake Artist - Fake Song (Official Video)"
        assert track.source_channel == "FakeArtistVEVO"
        assert track.added_by == job["user"]["id"]
        assert search_track_ids(db, "fake song", 10) == [track.id]


def test_overrides_apply_to_new_track(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake

    response = admin_client.post(
        "/api/import",
        json={"url": VIDEO_URL, "mode": "video", "title": "Real Title", "artist": "Real Artist"},
    )

    assert response.status_code == 201
    job = response.json()
    assert job["title"] == "Real Title"
    assert job["items"][0]["title"] == "Real Title"
    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == VIDEO_ID))
        assert track is not None
        assert track.title == "Real Title"
        assert track.artist.name == "Real Artist"


def test_blank_overrides_are_ignored(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake

    response = admin_client.post(
        "/api/import",
        json={"url": VIDEO_URL, "mode": "video", "title": "   ", "artist": " "},
    )

    assert response.status_code == 201
    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == VIDEO_ID))
        assert track is not None
        assert track.title == "Fake Song"
        assert track.artist.name == "Fake Artist"


def test_same_video_twice_reuses_track(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake

    first = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})
    second = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})

    assert first.status_code == 201
    assert second.status_code == 201
    job = second.json()
    assert job["status"] == "done"
    assert job["total"] == 1
    assert job["done"] == 1
    assert job["failed"] == 0
    assert job["skipped"] == 0
    assert job["finished_at"] is not None
    item = job["items"][0]
    assert item["status"] == "reused"
    assert item["track_id"] == first.json()["items"][0]["track_id"]
    with db_session(admin_client) as db:
        tracks = db.scalars(select(Track).where(Track.youtube_id == VIDEO_ID)).all()
        assert len(tracks) == 1


@pytest.mark.parametrize("status", ["pending", "ready"])
def test_existing_track_is_reused_without_reset(admin_client: TestClient, status: str) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake
    with db_session(admin_client) as db:
        track = add_track(db, VIDEO_ID, status=status)

    response = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})

    assert response.status_code == 201
    job = response.json()
    assert job["status"] == "done"
    assert job["done"] == 1
    assert job["finished_at"] is not None
    assert job["items"][0]["status"] == "reused"
    assert job["items"][0]["track_id"] == track.id
    with db_session(admin_client) as db:
        refreshed = db.get(Track, track.id)
        assert refreshed is not None
        assert refreshed.status == status


def test_overrides_ignored_for_existing_track(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake
    with db_session(admin_client) as db:
        track = add_track(db, VIDEO_ID, status="ready")

    response = admin_client.post(
        "/api/import",
        json={"url": VIDEO_URL, "mode": "video", "title": "Real Title", "artist": "Real Artist"},
    )

    assert response.status_code == 201
    assert response.json()["title"] == "Existing"
    with db_session(admin_client) as db:
        refreshed = db.get(Track, track.id)
        assert refreshed is not None
        assert refreshed.title == "Existing"
        assert refreshed.artist.name == "Existing Artist"


def test_failed_track_is_reset_to_pending(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake
    with db_session(admin_client) as db:
        track = add_track(db, VIDEO_ID, status="failed", error_code="network_error", error="timed out")

    response = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})

    assert response.status_code == 201
    job = response.json()
    assert job["status"] == "queued"
    assert job["items"][0]["status"] == "queued"
    assert job["items"][0]["track_id"] == track.id
    with db_session(admin_client) as db:
        refreshed = db.get(Track, track.id)
        assert refreshed is not None
        assert refreshed.status == "pending"
        assert refreshed.error_code is None
        assert refreshed.error is None


def test_video_mode_on_playlist_url_returns_400(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    app_for(admin_client).state.downloader = fake

    response = admin_client.post(
        "/api/import", json={"url": f"https://www.youtube.com/playlist?list={PLAYLIST_ID}", "mode": "video"}
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "unsupported_url"
    assert fake.calls == []


def test_playlist_mode_on_video_url_returns_400(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "playlist"})

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "unsupported_url"
    assert fake.calls == []


def test_target_playlist_not_found(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "video", "playlist_id": 1})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "playlist_not_found"
    assert fake.calls == []


@pytest.mark.parametrize(
    ("statuses", "expected"),
    [
        (["queued"], "queued"),
        (["downloading", "queued"], "running"),
        (["done", "failed"], "done"),
        (["failed", "skipped"], "failed"),
        (["skipped"], "failed"),
        (["reused"], "done"),
    ],
)
def test_refresh_job_status(client: TestClient, statuses: list[str], expected: str) -> None:
    with db_session(client) as db:
        user = create_user(db, "refreshjob")
        job = ImportJob(
            user_id=user.id,
            url=VIDEO_URL,
            type="video",
            title="Fake Song",
            status="queued",
            created_at=utcnow(),
        )
        db.add(job)
        db.flush()
        for position, status in enumerate(statuses):
            db.add(
                ImportJobItem(job_id=job.id, position=position, youtube_id=VIDEO_ID, title="t", status=status)
            )
        db.flush()

        refresh_job(job)

        assert job.status == expected
        assert job.total == len(statuses)
        if expected in ("done", "failed"):
            assert job.finished_at is not None
        else:
            assert job.finished_at is None


def test_list_jobs_scopes(admin_client: TestClient, client_factory: Callable[[str], TestClient]) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake
    other = client_factory("other")

    admin_job = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})
    other_job = other.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})
    assert admin_job.status_code == 201
    assert other_job.status_code == 201

    mine = admin_client.get("/api/import/jobs")
    assert mine.status_code == 200
    assert [job["id"] for job in mine.json()] == [admin_job.json()["id"]]

    other_mine = other.get("/api/import/jobs")
    assert other_mine.status_code == 200
    assert [job["id"] for job in other_mine.json()] == [other_job.json()["id"]]

    forbidden = other.get("/api/import/jobs", params={"scope": "all"})
    assert forbidden.status_code == 403
    assert forbidden.json()["error"]["code"] == "forbidden"

    all_jobs = admin_client.get("/api/import/jobs", params={"scope": "all"})
    assert all_jobs.status_code == 200
    ids = [job["id"] for job in all_jobs.json()]
    assert set(ids) == {admin_job.json()["id"], other_job.json()["id"]}
    assert ids[0] == other_job.json()["id"]


def test_get_job_detail_permissions(
    admin_client: TestClient, client_factory: Callable[[str], TestClient]
) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake
    owner = client_factory("owner")
    stranger = client_factory("stranger")

    job_id = owner.post("/api/import", json={"url": VIDEO_URL, "mode": "video"}).json()["id"]

    assert admin_client.get(f"/api/import/jobs/{job_id}").status_code == 200
    assert owner.get(f"/api/import/jobs/{job_id}").status_code == 200
    denied = stranger.get(f"/api/import/jobs/{job_id}")
    assert denied.status_code == 404
    assert denied.json()["error"]["code"] == "job_not_found"


def test_import_publishes_job_and_track_events(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app = app_for(admin_client)
    app.state.downloader = fake
    recorder = EventRecorder()
    app.state.events = recorder

    response = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})

    assert response.status_code == 201
    job = response.json()
    job_events = [event for event in recorder.events if event.type == "job"]
    track_events = [event for event in recorder.events if event.type == "track"]
    assert len(job_events) == 1
    job_event = job_events[0]
    assert job_event.user_id == job["user"]["id"]
    assert job_event.data["id"] == job["id"]
    assert job_event.data["status"] == "queued"
    assert len(track_events) == 1
    track_event = track_events[0]
    assert track_event.user_id is None
    with db_session(admin_client) as db:
        track_id = db.scalar(select(Track.id).where(Track.youtube_id == VIDEO_ID))
    assert track_event.data == {"id": track_id, "youtube_id": VIDEO_ID, "status": "pending"}


def test_reused_import_publishes_only_job_event(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app = app_for(admin_client)
    app.state.downloader = fake
    recorder = EventRecorder()
    app.state.events = recorder

    first = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})
    assert first.status_code == 201
    recorder.events.clear()
    second = admin_client.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})

    assert second.status_code == 201
    assert [event.type for event in recorder.events] == ["job"]


def test_import_requires_login(client: TestClient) -> None:
    response = client.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "not_authenticated"


SOUNDCLOUD_TRACK_ID = "123456789"
SOUNDCLOUD_URL = "https://soundcloud.com/sc-artist/sc-song"


def register_soundcloud(fake: FakeDownloader, url: str = SOUNDCLOUD_URL) -> None:
    fake.urls[url] = fake_video(
        SOUNDCLOUD_TRACK_ID,
        title="SC Artist - SC Song",
        channel="SC Artist",
        duration_s=42,
    )


def test_soundcloud_import_creates_track_and_reuses_it(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    register_soundcloud(fake)
    app_for(admin_client).state.downloader = fake

    first = admin_client.post(
        "/api/import", json={"url": "soundcloud.com/sc-artist/sc-song?si=x", "mode": "video"}
    )

    assert first.status_code == 201
    job = first.json()
    assert job["status"] == "queued"
    assert job["type"] == "video"
    assert job["url"] == SOUNDCLOUD_URL
    assert job["title"] == "SC Song"
    item = job["items"][0]
    assert item["youtube_id"] == SOUNDCLOUD_TRACK_ID
    assert item["status"] == "queued"
    track_id = item["track_id"]
    with db_session(admin_client) as db:
        track = db.get(Track, track_id)
        assert track is not None
        assert track.youtube_id == SOUNDCLOUD_TRACK_ID
        assert track.soundcloud_url == SOUNDCLOUD_URL
        assert track.title == "SC Song"
        assert track.artist.name == "SC Artist"
        assert track.duration_s == 42
        assert track.status == "pending"

    track_out = admin_client.get(f"/api/tracks/{track_id}")
    assert track_out.status_code == 200
    assert track_out.json()["soundcloud_url"] == SOUNDCLOUD_URL

    second = admin_client.post("/api/import", json={"url": SOUNDCLOUD_URL, "mode": "video"})

    assert second.status_code == 201
    reused = second.json()
    assert reused["status"] == "done"
    assert reused["items"][0]["status"] == "reused"
    assert reused["items"][0]["track_id"] == track_id
    with db_session(admin_client) as db:
        tracks = db.scalars(select(Track).where(Track.youtube_id == SOUNDCLOUD_TRACK_ID)).all()
        assert len(tracks) == 1


def test_soundcloud_worker_downloads_via_download_url(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    register_soundcloud(fake)
    app = app_for(admin_client)
    app.state.downloader = fake
    response = admin_client.post("/api/import", json={"url": SOUNDCLOUD_URL, "mode": "video"})
    assert response.status_code == 201
    track_id = response.json()["items"][0]["track_id"]

    asyncio.run(app.state.worker.run_until_idle())

    assert ("download_url", SOUNDCLOUD_URL) in fake.calls
    assert not any(kind == "download" for kind, _ in fake.calls)
    with db_session(admin_client) as db:
        track = db.get(Track, track_id)
        assert track is not None
        assert track.status == "ready"
        assert track.soundcloud_url == SOUNDCLOUD_URL
        assert track.youtube_id == SOUNDCLOUD_TRACK_ID


def test_replacing_soundcloud_source_with_youtube_clears_soundcloud_url(
    admin_client: TestClient,
) -> None:
    fake = FakeDownloader()
    register_soundcloud(fake)
    youtube_id = "ytsource001"
    fake.videos[youtube_id] = fake_video(
        youtube_id,
        title="New Source Title",
        channel="New Channel",
        duration_s=7,
    )
    app = app_for(admin_client)
    app.state.downloader = fake
    response = admin_client.post("/api/import", json={"url": SOUNDCLOUD_URL, "mode": "video"})
    assert response.status_code == 201
    track_id = response.json()["items"][0]["track_id"]

    replaced = admin_client.post(
        f"/api/tracks/{track_id}/source",
        json={"url": f"https://www.youtube.com/watch?v={youtube_id}"},
    )

    assert replaced.status_code == 200
    assert replaced.json()["youtube_id"] == youtube_id
    assert replaced.json()["soundcloud_url"] is None
    assert replaced.json()["status"] == "pending"
    with db_session(admin_client) as db:
        track = db.get(Track, track_id)
        assert track is not None
        assert track.soundcloud_url is None
        assert track.youtube_id == youtube_id

    asyncio.run(app.state.worker.run_until_idle())

    assert ("download", youtube_id) in fake.calls
    assert not any(kind == "download_url" for kind, _ in fake.calls)
    with db_session(admin_client) as db:
        track = db.get(Track, track_id)
        assert track is not None
        assert track.status == "ready"
        assert track.soundcloud_url is None
        assert track.youtube_id == youtube_id
