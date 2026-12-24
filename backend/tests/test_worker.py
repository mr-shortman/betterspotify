"""Worker pipeline tests."""

import asyncio
import contextlib
import time
from collections.abc import Callable
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

from homejam.config import Settings
from homejam.downloader import DownloadError
from homejam.events import Event
from homejam.models import ImportJob, ImportJobItem, Track, get_server_state
from homejam.worker import Worker
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import db_session
from tests.media_helpers import image_size

VIDEO_ID = "dQw4w9WgXcQ"
OTHER_IDS = ["aN3nP1MbKo0", "JgG2ebIZw2E", "0dsQ5Le6q0k"]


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


class EventRecorder:
    """Stands in for the event bus: records published events (no event loop needed)."""

    def __init__(self) -> None:
        self.events: list[Event] = []

    def publish(self, event: Event) -> None:
        self.events.append(event)


def test_worker_marks_track_ready(admin_client: TestClient, settings: Settings) -> None:
    fake = FakeDownloader()
    job = import_video(admin_client, fake)
    app = app_for(admin_client)
    asyncio.run(app.state.worker.run_until_idle())

    audio_path = settings.data_dir / "audio" / "dQ" / f"{VIDEO_ID}.m4a"
    assert audio_path.is_file()
    cover_600 = settings.data_dir / "covers" / f"{VIDEO_ID}_600.jpg"
    cover_120 = settings.data_dir / "covers" / f"{VIDEO_ID}_120.jpg"
    assert image_size(cover_600) == (600, 600)
    assert image_size(cover_120) == (120, 120)
    assert list((settings.data_dir / "tmp").iterdir()) == []

    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == VIDEO_ID))
        assert track is not None
        assert track.status == "ready"
        assert track.file_path == f"audio/dQ/{VIDEO_ID}.m4a"
        assert track.file_size is not None and track.file_size > 0
        assert track.codec == "aac"
        assert track.duration_s == 3
        assert track.loudness_lufs is not None
        assert track.gain_db is not None
        assert track.cover_id == track.youtube_id
        assert track.cover_hue is not None
        assert track.cover_saturation is not None
        assert track.error_code is None
        assert track.error is None
        item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
        assert item is not None
        assert item.status == "done"
        assert item.progress == 1.0
        assert item.attempts == 1
        refreshed = db.get(ImportJob, job["id"])
        assert refreshed is not None
        assert refreshed.status == "done"
        assert refreshed.finished_at is not None
        assert get_server_state(db, "last_download_success_at") is not None


def test_worker_transcodes_flac_source_to_aac(admin_client: TestClient, settings: Settings) -> None:
    fake = FakeDownloader()
    fake.audio_codec[VIDEO_ID] = "flac"
    import_video(admin_client, fake)
    asyncio.run(app_for(admin_client).state.worker.run_until_idle())

    audio_path = settings.data_dir / "audio" / "dQ" / f"{VIDEO_ID}.m4a"
    assert audio_path.is_file()
    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == VIDEO_ID))
        assert track is not None
        assert track.status == "ready"
        assert track.codec == "aac"
        assert track.source_audio and track.source_audio["codec"] == "flac"
        assert track.source_audio["flac"]
        assert (audio_path.with_suffix(".original")).read_bytes().startswith(b"fLaC")
        assert audio_path.with_suffix(".flac").is_file()


def test_worker_leaves_space_for_the_database(admin_client: TestClient, settings: Settings) -> None:
    fake = FakeDownloader()
    job = import_video(admin_client, fake)
    settings.min_free_space_mb = 2**50
    asyncio.run(app_for(admin_client).state.worker.run_until_idle())
    assert ("download", VIDEO_ID) not in fake.calls
    with db_session(admin_client) as db:
        track = db.get(Track, job["items"][0]["track_id"])
        assert track is not None
        assert (track.status, track.error_code) == ("failed", "storage_full")


def test_worker_download_error_fails_item_and_track(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.download_errors[VIDEO_ID] = [DownloadError("video_private", "Private video")]
    job = import_video(admin_client, fake)
    asyncio.run(app_for(admin_client).state.worker.run_until_idle())

    with db_session(admin_client) as db:
        item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
        assert item is not None
        assert item.status == "failed"
        assert item.error_code == "video_private"
        assert item.error == "Private video"
        track = db.get(Track, job["items"][0]["track_id"])
        assert track is not None
        assert track.status == "failed"
        assert track.error_code == "video_private"
        assert track.error == "Private video"
        refreshed = db.get(ImportJob, job["id"])
        assert refreshed is not None
        assert refreshed.status == "failed"
        assert refreshed.finished_at is not None


def test_worker_without_thumbnail_is_ready_without_cover(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.no_thumbnail.add(VIDEO_ID)
    import_video(admin_client, fake)
    asyncio.run(app_for(admin_client).state.worker.run_until_idle())

    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == VIDEO_ID))
        assert track is not None
        assert track.status == "ready"
        assert track.cover_id is None


def test_worker_limits_parallel_downloads(admin_client: TestClient) -> None:
    fake = FakeDownloader(delay_s=0.3)
    app = app_for(admin_client)
    app.state.settings.max_parallel_downloads = 2
    for youtube_id in [VIDEO_ID, *OTHER_IDS]:
        import_video(admin_client, fake, youtube_id)
    asyncio.run(app.state.worker.run_until_idle())

    assert fake.max_concurrent == 2
    with db_session(admin_client) as db:
        tracks = db.scalars(select(Track).where(Track.youtube_id.in_([VIDEO_ID, *OTHER_IDS]))).all()
        assert len(tracks) == 4
        assert all(track.status == "ready" for track in tracks)
        jobs = db.scalars(select(ImportJob)).all()
        assert len(jobs) == 4
        assert all(job.status == "done" for job in jobs)


def test_run_loop_claims_wake_and_processes(admin_client: TestClient) -> None:
    """The production loop: idle until `wake()`, then claims and processes; cancelled at the end."""
    fake = FakeDownloader()
    app = app_for(admin_client)
    app.state.downloader = fake
    worker = app.state.worker

    async def scenario() -> None:
        task = asyncio.create_task(worker.run())
        try:
            await asyncio.sleep(0.1)  # let run() reach its idle wait (nothing claimable yet)
            job = import_video(admin_client, fake)
            worker.wake()
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                with db_session(admin_client) as db:
                    item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
                if item is not None and item.status == "done":
                    return
                await asyncio.sleep(0.05)
            raise AssertionError("the worker never finished the item")
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    asyncio.run(scenario())
    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == VIDEO_ID))
        assert track is not None
        assert track.status == "ready"


def test_run_loop_survives_a_busy_database(admin_client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """One error while claiming, and one that leaves an item behind: the import goes on by itself."""
    fake = FakeDownloader()
    app = app_for(admin_client)
    worker = app.state.worker
    worker.error_pause = 0.01
    worker.retry_delays = (0, 0)
    errors = {"claim": 1, "process": 1}

    def failing(name: str, original: Callable[..., Any]) -> Callable[..., Any]:
        def call(*args: Any) -> Any:
            if errors[name] > 0:
                errors[name] -= 1
                raise OperationalError("UPDATE", {}, Exception("database is locked"))
            return original(*args)

        return call

    monkeypatch.setattr(worker, "claim_next", failing("claim", worker.claim_next))
    monkeypatch.setattr(worker, "process_item", failing("process", worker.process_item))
    job = import_video(admin_client, fake)

    async def scenario() -> None:
        task = asyncio.create_task(worker.run())
        try:
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                with db_session(admin_client) as db:
                    item = db.scalar(select(ImportJobItem).where(ImportJobItem.job_id == job["id"]))
                if item is not None and item.status == "done":
                    assert item.attempts == 2
                    return
                assert not task.done()
                await asyncio.sleep(0.05)
            raise AssertionError("the worker never finished the item")
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    asyncio.run(scenario())
    assert errors == {"claim": 0, "process": 0}


def test_worker_publishes_item_track_and_job_events(admin_client: TestClient, settings: Settings) -> None:
    fake = FakeDownloader()
    job = import_video(admin_client, fake)
    app = app_for(admin_client)
    recorder = EventRecorder()
    worker = Worker(app.state.sessionmaker, settings, lambda: app.state.downloader, recorder)
    asyncio.run(worker.run_until_idle())

    user_id = job["user"]["id"]
    item_statuses = [event.data["item"]["status"] for event in recorder.events if event.type == "job_item"]
    assert item_statuses[0] == "downloading"
    assert "processing" in item_statuses
    assert item_statuses.index("processing") > item_statuses.index("downloading")
    assert item_statuses[-1] == "done"
    track_ready_indexes = [
        index
        for index, event in enumerate(recorder.events)
        if event.type == "track" and event.data["status"] == "ready"
    ]
    assert track_ready_indexes
    job_done_indexes = [
        index
        for index, event in enumerate(recorder.events)
        if event.type == "job" and event.data["status"] == "done"
    ]
    assert job_done_indexes and job_done_indexes[-1] > track_ready_indexes[-1]
    assert recorder.events[-1].type == "job"
    assert all(event.user_id == user_id for event in recorder.events if event.type in ("job", "job_item"))
    assert all(event.user_id is None for event in recorder.events if event.type == "track")
