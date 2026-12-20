"""Retry, restart recovery and job retry tests (task 013, SPEC §3.3 "Errors and retries" and "Restart",
appendix B "Import")."""

import asyncio
from collections.abc import Callable
from datetime import timedelta
from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from betterspotify.downloader import DownloadError
from betterspotify.models import ImportJob, ImportJobItem, Track, utcnow
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import db_session

VIDEO_ID = "dQw4w9WgXcQ"
OTHER_ID = "aN3nP1MbKo0"


def app_for(client: TestClient) -> FastAPI:
    """The client fixture's app is a FastAPI instance; starlette types TestClient.app as an ASGI callable."""
    return cast(FastAPI, client.app)


def import_video(admin_client: TestClient, fake: FakeDownloader, youtube_id: str = VIDEO_ID) -> dict:
    """Register a video in the fake, point the app at it and create an import job for it."""
    fake.videos[youtube_id] = fake_video(youtube_id)
    app = app_for(admin_client)
    app.state.downloader = fake
    response = admin_client.post(
        "/api/import", json={"url": f"https://www.youtube.com/watch?v={youtube_id}", "mode": "video"}
    )
    assert response.status_code == 201
    return response.json()


def downloads_of(fake: FakeDownloader, youtube_id: str) -> int:
    return sum(1 for kind, video_id in fake.calls if kind == "download" and video_id == youtube_id)


def test_transient_errors_are_retried_until_success(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.download_errors[VIDEO_ID] = [
        DownloadError("network_error", "timed out"),
        DownloadError("network_error", "connection reset"),
    ]
    job = import_video(admin_client, fake)
    app = app_for(admin_client)
    app.state.worker.retry_delays = (0, 0)
    asyncio.run(app.state.worker.run_until_idle())

    assert downloads_of(fake, VIDEO_ID) == 3
    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == VIDEO_ID))
        assert track is not None
        assert track.status == "ready"
        item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
        assert item is not None
        assert item.status == "done"
        assert item.attempts == 3
        assert item.error_code is None
        assert item.error is None
        refreshed = db.get(ImportJob, job["id"])
        assert refreshed is not None
        assert refreshed.status == "done"
        assert refreshed.finished_at is not None


def test_transient_errors_exhaust_attempts_and_fail(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.download_errors[VIDEO_ID] = [DownloadError("unknown_error", "boom") for _ in range(3)]
    job = import_video(admin_client, fake)
    app = app_for(admin_client)
    app.state.worker.retry_delays = (0, 0)
    asyncio.run(app.state.worker.run_until_idle())

    assert downloads_of(fake, VIDEO_ID) == 3
    with db_session(admin_client) as db:
        item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
        assert item is not None
        assert item.status == "failed"
        assert item.attempts == 3
        assert item.error_code == "unknown_error"
        assert item.error == "boom"
        track = db.get(Track, item.track_id)
        assert track is not None
        assert track.status == "failed"
        assert track.error_code == "unknown_error"
        refreshed = db.get(ImportJob, job["id"])
        assert refreshed is not None
        assert refreshed.status == "failed"


def test_permanent_error_fails_after_one_attempt(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.download_errors[VIDEO_ID] = [DownloadError("geo_blocked", "Not available in your country")]
    job = import_video(admin_client, fake)
    asyncio.run(app_for(admin_client).state.worker.run_until_idle())

    assert downloads_of(fake, VIDEO_ID) == 1
    with db_session(admin_client) as db:
        item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
        assert item is not None
        assert item.status == "failed"
        assert item.attempts == 1
        assert item.error_code == "geo_blocked"
        track = db.get(Track, item.track_id)
        assert track is not None
        assert track.status == "failed"
        refreshed = db.get(ImportJob, job["id"])
        assert refreshed is not None
        assert refreshed.status == "failed"


def test_transient_error_schedules_backoff_and_blocks_claim(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.download_errors[VIDEO_ID] = [DownloadError("network_error", "timed out")]
    job = import_video(admin_client, fake)
    app = app_for(admin_client)
    worker = app.state.worker
    worker.retry_delays = (10, 60)
    asyncio.run(worker.run_until_idle())

    with db_session(admin_client) as db:
        item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
        assert item is not None
        assert item.status == "queued"
        assert item.attempts == 1
        assert item.error_code == "network_error"  # kept for display
        assert item.error == "timed out"
        assert item.next_attempt_at is not None
        delay_s = (item.next_attempt_at - utcnow()).total_seconds()
        assert 5 <= delay_s <= 15  # about 10 s after the first attempt
        track = db.get(Track, item.track_id)
        assert track is not None
        assert track.status == "pending"
        assert worker.claim_next() is None  # not due yet
        item.next_attempt_at = utcnow() - timedelta(seconds=1)
        db.commit()

    assert worker.claim_next() is not None  # due now

    # The second transient error waits 60 s (retry_delays[1]).
    fake.download_errors[VIDEO_ID] = [DownloadError("network_error", "timed out again")]
    worker.process_item(job["items"][0]["id"])
    with db_session(admin_client) as db:
        item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
        assert item is not None
        assert item.status == "queued"
        assert item.attempts == 2
        assert item.next_attempt_at is not None
        delay_s = (item.next_attempt_at - utcnow()).total_seconds()
        assert 55 <= delay_s <= 65
        assert worker.claim_next() is None


def test_recovery_resets_interrupted_items(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    fake.videos[OTHER_ID] = fake_video(OTHER_ID)
    app = app_for(admin_client)
    app.state.downloader = fake

    first = admin_client.post(
        "/api/import", json={"url": f"https://www.youtube.com/watch?v={VIDEO_ID}", "mode": "video"}
    )
    second = admin_client.post(
        "/api/import", json={"url": f"https://www.youtube.com/watch?v={OTHER_ID}", "mode": "video"}
    )
    assert first.status_code == 201
    assert second.status_code == 201

    with db_session(admin_client) as db:
        # Job 1: its only item was claimed and left mid-download.
        item1 = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == first.json()["id"]))
        assert item1 is not None
        item1.status = "downloading"
        item1.attempts = 1
        item1.progress = 0.4
        track1 = db.get(Track, item1.track_id)
        assert track1 is not None
        track1.status = "downloading"
        # Job 2: one item finished earlier, the second was left mid-processing.
        job2 = db.get(ImportJob, second.json()["id"])
        assert job2 is not None
        finished = job2.items[0]
        finished.status = "done"
        finished.progress = 1.0
        track2 = db.get(Track, finished.track_id)
        assert track2 is not None
        track2.status = "ready"
        db.add(
            ImportJobItem(job_id=job2.id, position=1, youtube_id=OTHER_ID, title="Other", status="processing")
        )
        db.commit()

    # Restart: a new TestClient context runs the lifespan, which calls recover().
    with TestClient(app):
        pass

    with db_session(admin_client) as db:
        item1 = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == first.json()["id"]))
        assert item1 is not None
        assert item1.status == "queued"
        assert item1.attempts == 1  # unchanged
        assert item1.next_attempt_at is None
        assert item1.progress == 0.0
        track1 = db.get(Track, item1.track_id)
        assert track1 is not None
        assert track1.status == "pending"
        job1 = db.get(ImportJob, first.json()["id"])
        assert job1 is not None
        assert job1.status == "queued"  # nothing started yet
        job2 = db.get(ImportJob, second.json()["id"])
        assert job2 is not None
        assert job2.status == "running"  # a finished item plus the re-queued one
        interrupted = db.scalar(
            select(ImportJobItem).where(ImportJobItem.job_id == job2.id, ImportJobItem.position == 1)
        )
        assert interrupted is not None
        assert interrupted.status == "queued"


def test_retry_requeues_failed_items(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.download_errors[VIDEO_ID] = [DownloadError("video_private", "Private video")]
    job = import_video(admin_client, fake)
    app = app_for(admin_client)
    asyncio.run(app.state.worker.run_until_idle())

    with db_session(admin_client) as db:
        item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
        assert item is not None
        assert item.status == "failed"

    response = admin_client.post(f"/api/import/jobs/{job['id']}/retry")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "queued"  # not finished any more
    assert body["finished_at"] is None
    assert body["items"][0]["status"] == "queued"
    assert body["items"][0]["attempts"] == 0
    assert body["items"][0]["error_code"] is None
    assert body["items"][0]["error"] is None
    with db_session(admin_client) as db:
        track = db.get(Track, job["items"][0]["track_id"])
        assert track is not None
        assert track.status == "pending"
        assert track.error_code is None
        assert track.error is None

    asyncio.run(app.state.worker.run_until_idle())
    with db_session(admin_client) as db:
        track = db.get(Track, job["items"][0]["track_id"])
        assert track is not None
        assert track.status == "ready"
        item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
        assert item is not None
        assert item.status == "done"
        refreshed = db.get(ImportJob, job["id"])
        assert refreshed is not None
        assert refreshed.status == "done"


def test_retry_without_failed_items_is_409(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    job = import_video(admin_client, fake)

    response = admin_client.post(f"/api/import/jobs/{job['id']}/retry")

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "nothing_to_retry"


def test_retry_on_another_users_job_is_404(
    admin_client: TestClient, client_factory: Callable[[str], TestClient]
) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app_for(admin_client).state.downloader = fake
    job_id = admin_client.post(
        "/api/import", json={"url": f"https://www.youtube.com/watch?v={VIDEO_ID}", "mode": "video"}
    ).json()["id"]
    stranger = client_factory("stranger")

    response = stranger.post(f"/api/import/jobs/{job_id}/retry")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "job_not_found"


def test_retry_reuses_track_finished_by_another_job(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.download_errors[VIDEO_ID] = [DownloadError("video_private", "Private video")]
    job1 = import_video(admin_client, fake)
    app = app_for(admin_client)
    asyncio.run(app.state.worker.run_until_idle())

    # Another job imports the same video: the failed track is reset and finishes.
    job2 = admin_client.post(
        "/api/import", json={"url": f"https://www.youtube.com/watch?v={VIDEO_ID}", "mode": "video"}
    )
    assert job2.status_code == 201
    assert job2.json()["items"][0]["status"] == "queued"
    asyncio.run(app.state.worker.run_until_idle())
    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == VIDEO_ID))
        assert track is not None
        assert track.status == "ready"

    response = admin_client.post(f"/api/import/jobs/{job1['id']}/retry")
    assert response.status_code == 200
    body = response.json()
    assert body["items"][0]["status"] == "reused"
    assert body["status"] == "done"
    assert body["finished_at"] is not None


def test_retry_keeps_failed_item_when_track_was_deleted(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.download_errors[VIDEO_ID] = [DownloadError("video_private", "Private video")]
    job = import_video(admin_client, fake)
    asyncio.run(app_for(admin_client).state.worker.run_until_idle())

    with db_session(admin_client) as db:
        item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
        assert item is not None
        track = db.get(Track, item.track_id)
        assert track is not None
        db.delete(track)
        db.commit()

    response = admin_client.post(f"/api/import/jobs/{job['id']}/retry")
    assert response.status_code == 200
    body = response.json()
    assert body["items"][0]["status"] == "failed"
    assert body["items"][0]["track_id"] is None
    assert body["status"] == "failed"
