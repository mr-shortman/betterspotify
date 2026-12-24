"""What the worker does while YouTube blocks the server."""

import asyncio
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from homejam import worker as worker_module
from homejam.downloader import DownloadError, DownloadResult, ProgressCallback
from homejam.models import RADIO_JOB_URL, ImportJob, ImportJobItem, Track, utcnow
from homejam.worker import MAX_BLOCKED_ATTEMPTS, Brake, Worker
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import db_session
from tests.test_worker_retries import OTHER_ID, VIDEO_ID, app_for, downloads_of, import_video

THIRD_ID = "kJQP7kiw5Fk"
SOUNDCLOUD_URL = "https://soundcloud.com/artist/song"


@pytest.fixture
def later(monkeypatch: pytest.MonkeyPatch) -> list[timedelta]:
    """The clock of the worker; add what has passed."""
    passed: list[timedelta] = []
    monkeypatch.setattr(worker_module, "utcnow", lambda: utcnow() + sum(passed, timedelta()))
    return passed


def blocked(code: str = "bot_detected") -> DownloadError:
    return DownloadError(code, "Sign in to confirm you are not a bot")


def run(client: TestClient) -> Worker:
    worker: Worker = app_for(client).state.worker
    asyncio.run(worker.run_until_idle())
    return worker


def states(client: TestClient) -> dict[str, tuple[str, str | None]]:
    with db_session(client) as db:
        items = db.scalars(select(ImportJobItem)).all()
        return {item.youtube_id: (item.status, item.error_code) for item in items}


def test_every_block_in_a_row_lasts_longer(later: list[timedelta]) -> None:
    brake = Brake((10, 20))
    lengths = []
    for _ in range(3):
        start = worker_module.utcnow()
        until = brake.pull("bot_detected")
        assert brake.pull("youtube_rate_limited") == until  # another download that ran at the same time
        assert brake.code() == "bot_detected"
        brake.loaded()  # began before the block
        lengths.append(round((until - start).total_seconds()))
        later.append(timedelta(seconds=lengths[-1] + 1))
        assert (brake.code(), brake.testing) == (None, True)
    assert lengths == [10, 20, 20]
    brake.loaded()
    assert not brake.testing
    assert round((brake.pull("bot_detected") - worker_module.utcnow()).total_seconds()) == 10


@pytest.mark.parametrize("code", ["bot_detected", "youtube_rate_limited"])
def test_all_downloads_wait_and_go_on_by_themselves(
    admin_client: TestClient, later: list[timedelta], code: str
) -> None:
    fake = FakeDownloader()
    app_for(admin_client).state.settings.max_parallel_downloads = 1
    for youtube_id in (VIDEO_ID, OTHER_ID, THIRD_ID):
        import_video(admin_client, fake, youtube_id)
    fake.download_errors[VIDEO_ID] = [blocked(code)]
    fake.calls.clear()
    worker = run(admin_client)
    assert fake.calls == [("download", VIDEO_ID)]
    assert states(admin_client) == {
        VIDEO_ID: ("queued", code),
        OTHER_ID: ("queued", None),
        THIRD_ID: ("queued", None),
    }

    # Another one shows whether the block is over.
    later.append(timedelta(minutes=15, seconds=1))
    fake.download_errors[OTHER_ID] = [blocked(code)]
    run(admin_client)
    assert fake.calls[1:] == [("download", OTHER_ID)]
    later.append(timedelta(minutes=16))
    run(admin_client)
    assert len(fake.calls) == 2  # the second block lasts half an hour

    later.append(timedelta(minutes=16))
    run(admin_client)
    assert {status for status, _ in states(admin_client).values()} == {"done"}
    assert not worker.brake.testing


def test_one_download_at_a_time_shows_whether_the_block_is_over(
    admin_client: TestClient, later: list[timedelta]
) -> None:
    fake = FakeDownloader()
    app_for(admin_client).state.settings.max_parallel_downloads = 3
    for youtube_id in (VIDEO_ID, OTHER_ID, THIRD_ID):
        import_video(admin_client, fake, youtube_id)
        fake.download_errors[youtube_id] = [blocked()]
    worker: Worker = app_for(admin_client).state.worker
    worker.brake.pull("bot_detected")
    later.append(timedelta(minutes=16))
    fake.calls.clear()
    run(admin_client)
    assert fake.calls == [("download", VIDEO_ID)]


def test_a_block_that_begins_during_the_pause_stops_the_waiting_download(admin_client: TestClient) -> None:
    class Pausing(FakeDownloader):
        asked = False

        def download(self, video_id: str, work_dir: Path, progress: ProgressCallback) -> DownloadResult:
            app_for(admin_client).state.worker.brake.pull("bot_detected")
            progress(0.0)
            self.asked = True
            return super().download(video_id, work_dir, progress)

    fake = Pausing()
    import_video(admin_client, fake)
    run(admin_client)
    assert not fake.asked
    assert states(admin_client) == {VIDEO_ID: ("queued", "bot_detected")}


def test_soundcloud_goes_on_and_does_not_stop_youtube(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    app = app_for(admin_client)
    app.state.downloader = fake
    app.state.worker.retry_delays = (0, 0)
    import_video(admin_client, fake)
    fake.urls[SOUNDCLOUD_URL] = fake_video("123456789")
    response = admin_client.post("/api/import", json={"url": SOUNDCLOUD_URL, "mode": "video"})
    assert response.status_code == 201
    app.state.worker.brake.pull("bot_detected")
    run(admin_client)
    assert sorted(status for status, _ in states(admin_client).values()) == ["done", "queued"]
    assert downloads_of(fake, VIDEO_ID) == 0

    app.state.worker.release_brake()
    fake.urls[SOUNDCLOUD_URL + "2"] = fake_video("987654321")
    admin_client.post("/api/import", json={"url": SOUNDCLOUD_URL + "2", "mode": "video"})
    fake.download_errors[SOUNDCLOUD_URL + "2"] = [blocked("youtube_rate_limited")]
    worker = run(admin_client)
    assert {status for status, _ in states(admin_client).values()} == {"done"}
    assert worker.brake.code() is None


def test_a_song_of_a_radio_fails_at_once_without_a_request(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    job = import_video(admin_client, fake)
    with db_session(admin_client) as db:
        row = db.get(ImportJob, job["id"])
        assert row is not None
        row.url = RADIO_JOB_URL
        db.commit()
    app_for(admin_client).state.worker.brake.pull("bot_detected")
    run(admin_client)
    assert downloads_of(fake, VIDEO_ID) == 0
    assert states(admin_client) == {VIDEO_ID: ("failed", "bot_detected")}
    with db_session(admin_client) as db:
        track = db.scalar(select(Track))
        assert track is not None
        assert (track.status, track.error_code) == ("failed", "bot_detected")


def test_a_video_that_is_always_blocked_fails_in_the_end(
    admin_client: TestClient, later: list[timedelta]
) -> None:
    fake = FakeDownloader()
    import_video(admin_client, fake)
    fake.download_errors[VIDEO_ID] = [blocked() for _ in range(MAX_BLOCKED_ATTEMPTS)]
    for _ in range(MAX_BLOCKED_ATTEMPTS):
        assert states(admin_client)[VIDEO_ID][0] == "queued"
        run(admin_client)
        later.append(timedelta(minutes=62))
    assert downloads_of(fake, VIDEO_ID) == MAX_BLOCKED_ATTEMPTS
    assert states(admin_client) == {VIDEO_ID: ("failed", "bot_detected")}


def test_new_cookies_end_the_wait(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    import_video(admin_client, fake)
    fake.download_errors[VIDEO_ID] = [blocked()]
    run(admin_client)
    assert states(admin_client) == {VIDEO_ID: ("queued", "bot_detected")}
    cookies = ("cookies.txt", b"# Netscape HTTP Cookie File\n", "text/plain")
    assert admin_client.put("/api/admin/cookies", files={"file": cookies}).status_code == 204
    run(admin_client)
    assert states(admin_client) == {VIDEO_ID: ("done", None)}
