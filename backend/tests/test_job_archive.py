"""Cancelling, deleting and archiving imports (SPEC §3.11)."""

import asyncio
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from betterspotify.config import Settings
from betterspotify.downloader import (
    DownloadError,
    DownloadResult,
    PlaylistEntry,
    PlaylistInfo,
    ProgressCallback,
)
from betterspotify.models import (
    ImportJob,
    ImportJobItem,
    PlayHistory,
    Playlist,
    PlaylistTrack,
    SpotifyImport,
    Track,
    User,
    utcnow,
)
from betterspotify.scheduler import Scheduler
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session

IDS = ["aaaaaaaaaa1", "aaaaaaaaaa2", "aaaaaaaaaa3"]
PLAYLIST_ID = "PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG"
PLAYLIST_URL = f"https://www.youtube.com/playlist?list={PLAYLIST_ID}"


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


@pytest.fixture
def fake(admin_client: TestClient) -> FakeDownloader:
    downloader = FakeDownloader()
    for number, youtube_id in enumerate(IDS):
        downloader.videos[youtube_id] = fake_video(youtube_id, title=f"Artist - Song {number}")
    downloader.playlists[PLAYLIST_ID] = PlaylistInfo(
        playlist_id=PLAYLIST_ID,
        title="Mixtape",
        channel="Someone",
        entries=[
            PlaylistEntry(youtube_id, f"Artist - Song {number}", 3, True, {"id": youtube_id})
            for number, youtube_id in enumerate(IDS)
        ],
    )
    app_for(admin_client).state.downloader = downloader
    return downloader


def import_playlist(client: TestClient) -> dict[str, Any]:
    response = client.post("/api/import", json={"url": PLAYLIST_URL, "mode": "playlist"})
    assert response.status_code == 201
    return cast(dict[str, Any], response.json())


def import_video(client: TestClient, youtube_id: str) -> dict[str, Any]:
    url = f"https://www.youtube.com/watch?v={youtube_id}"
    response = client.post("/api/import", json={"url": url, "mode": "video"})
    assert response.status_code == 201
    return cast(dict[str, Any], response.json())


def run_worker(client: TestClient) -> None:
    asyncio.run(app_for(client).state.worker.run_until_idle())


def fail(fake: FakeDownloader, *youtube_ids: str) -> None:
    for youtube_id in youtube_ids:
        fake.download_errors[youtube_id] = [DownloadError("video_private", "Private video")]


def track_states(client: TestClient) -> dict[str, str]:
    with db_session(client) as db:
        return {track.youtube_id: track.status for track in db.scalars(select(Track))}


def jobs(client: TestClient, path: str = "/api/import/jobs") -> list[dict[str, Any]]:
    response = client.get(path)
    assert response.status_code == 200
    return cast(list[dict[str, Any]], response.json())


# --- deleting -------------------------------------------------------------------------------------------


def test_delete_half_failed_playlist_keeps_what_was_loaded(
    admin_client: TestClient, fake: FakeDownloader, settings: Settings
) -> None:
    fail(fake, IDS[1])
    job = import_playlist(admin_client)
    run_worker(admin_client)
    assert jobs(admin_client)[0]["unresolved"] == 1

    assert admin_client.delete(f"/api/import/jobs/{job['id']}").status_code == 204

    assert jobs(admin_client) == []
    assert admin_client.get(f"/api/import/jobs/{job['id']}").status_code == 404
    assert track_states(admin_client) == {IDS[0]: "ready", IDS[2]: "ready"}
    with db_session(admin_client) as db:
        playlist = db.get_one(Playlist, job["playlist_id"])
        entries = db.scalars(select(PlaylistTrack).where(PlaylistTrack.playlist_id == playlist.id)).all()
        assert len(entries) == 2
        assert db.scalars(select(ImportJobItem)).all() == []
        for track in db.scalars(select(Track)):
            assert track.file_path is not None
            assert (settings.data_dir / track.file_path).is_file()


def test_delete_removes_the_playlist_that_would_be_empty(
    admin_client: TestClient, fake: FakeDownloader
) -> None:
    fail(fake, *IDS)
    job = import_playlist(admin_client)
    run_worker(admin_client)

    assert admin_client.delete(f"/api/import/jobs/{job['id']}").status_code == 204

    assert track_states(admin_client) == {}
    assert admin_client.get(f"/api/playlists/{job['playlist_id']}").status_code == 404


def test_delete_keeps_a_playlist_that_the_user_chose(admin_client: TestClient, fake: FakeDownloader) -> None:
    playlist = admin_client.post("/api/playlists", json={"name": "Mine"}).json()
    fail(fake, IDS[0])
    url = f"https://www.youtube.com/watch?v={IDS[0]}"
    body = {"url": url, "mode": "video", "playlist_id": playlist["id"]}
    job = admin_client.post("/api/import", json=body).json()
    run_worker(admin_client)

    assert admin_client.delete(f"/api/import/jobs/{job['id']}").status_code == 204

    assert track_states(admin_client) == {}
    assert admin_client.get(f"/api/playlists/{playlist['id']}").status_code == 200


def test_delete_also_removes_the_spotify_import(admin_client: TestClient, fake: FakeDownloader) -> None:
    job = import_video(admin_client, IDS[0])
    run_worker(admin_client)
    with db_session(admin_client) as db:
        user_id = db.scalars(select(User.id)).one()
        for job_id in (job["id"], None):
            db.add(
                SpotifyImport(
                    user_id=user_id,
                    source="link",
                    url="https://open.spotify.com/playlist/x",
                    name="Vibe",
                    status="imported",
                    job_id=job_id,
                    created_at=utcnow(),
                )
            )
        db.commit()

    assert admin_client.delete(f"/api/import/jobs/{job['id']}").status_code == 204

    with db_session(admin_client) as db:
        assert [imp.job_id for imp in db.scalars(select(SpotifyImport))] == [None]


def test_delete_leaves_a_failed_song_to_the_other_import(
    admin_client: TestClient, fake: FakeDownloader
) -> None:
    fail(fake, IDS[0])
    first = import_video(admin_client, IDS[0])
    run_worker(admin_client)
    fail(fake, IDS[0])
    second = import_video(admin_client, IDS[0])
    run_worker(admin_client)

    assert admin_client.delete(f"/api/import/jobs/{first['id']}").status_code == 204
    assert track_states(admin_client) == {IDS[0]: "failed"}
    assert admin_client.delete(f"/api/import/jobs/{second['id']}").status_code == 204
    assert track_states(admin_client) == {}


def test_delete_keeps_a_song_that_was_played(admin_client: TestClient, fake: FakeDownloader) -> None:
    """Its source was replaced, and the new one failed: likes, history and playlists stay."""
    fail(fake, IDS[0])
    job = import_video(admin_client, IDS[0])
    run_worker(admin_client)
    with db_session(admin_client) as db:
        track = db.scalars(select(Track)).one()
        db.add(PlayHistory(user_id=track.added_by, track_id=track.id, played_at=utcnow(), played_ms=30_000))
        db.commit()

    assert admin_client.delete(f"/api/import/jobs/{job['id']}").status_code == 204
    assert track_states(admin_client) == {IDS[0]: "failed"}


def test_only_finished_own_jobs_can_be_deleted_or_archived(
    admin_client: TestClient, fake: FakeDownloader, client_factory: Callable[[str, str], TestClient]
) -> None:
    job = import_video(admin_client, IDS[0])
    url = f"/api/import/jobs/{job['id']}"
    for response in (admin_client.delete(url), admin_client.post(f"{url}/archive")):
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "job_active"

    other = client_factory("bob", "user")
    for response in (other.delete(url), other.post(f"{url}/archive"), other.post(f"{url}/cancel")):
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "job_not_found"


# --- cancelling -----------------------------------------------------------------------------------------


def test_cancel_before_anything_is_loaded_leaves_nothing(
    admin_client: TestClient, fake: FakeDownloader
) -> None:
    job = import_playlist(admin_client)

    response = admin_client.post(f"/api/import/jobs/{job['id']}/cancel")

    assert response.status_code == 200
    cancelled = response.json()
    assert (cancelled["skipped"], cancelled["cancelled"], cancelled["unresolved"]) == (3, 3, 0)
    assert cancelled["archived_at"] is not None
    assert cancelled["playlist_id"] is None
    assert {(item["status"], item["error_code"], item["track_id"]) for item in cancelled["items"]} == {
        ("skipped", "cancelled", None)
    }
    assert track_states(admin_client) == {}
    assert admin_client.get("/api/playlists").json() == []
    run_worker(admin_client)
    assert ("download", IDS[0]) not in fake.calls

    again = admin_client.post(f"/api/import/jobs/{job['id']}/cancel")
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "nothing_to_cancel"


class CancellingDownloader(FakeDownloader):
    """The user cancels while the video `at` is loading."""

    def __init__(self, source: FakeDownloader, at: str, cancel: Callable[[], None]) -> None:
        super().__init__()
        self.videos = source.videos
        self._at = at
        self._cancel = cancel

    def download(self, video_id: str, work_dir: Path, progress: ProgressCallback) -> DownloadResult:
        if video_id == self._at:
            self._cancel()
        return super().download(video_id, work_dir, progress)


@pytest.mark.parametrize("delete_too", [False, True])
def test_cancel_stops_a_running_download(
    admin_client: TestClient, fake: FakeDownloader, settings: Settings, delete_too: bool
) -> None:
    settings.max_parallel_downloads = 1
    job = import_playlist(admin_client)
    url = f"/api/import/jobs/{job['id']}"

    def cancel() -> None:
        assert admin_client.post(f"{url}/cancel").status_code == 200
        if delete_too:
            assert admin_client.delete(url).status_code == 204

    app_for(admin_client).state.downloader = CancellingDownloader(fake, IDS[1], cancel)
    run_worker(admin_client)

    assert track_states(admin_client) == {IDS[0]: "ready"}
    assert list((settings.data_dir / "tmp").iterdir()) == []
    assert not (settings.data_dir / "audio" / IDS[1][:2] / f"{IDS[1]}.m4a").exists()
    if delete_too:
        assert admin_client.get(url).status_code == 404
        return
    after = admin_client.get(url).json()
    assert (after["status"], after["done"], after["cancelled"], after["failed"]) == ("done", 1, 2, 0)
    assert after["archived_at"] is not None


def test_cancel_wins_against_an_error_of_the_download(admin_client: TestClient, fake: FakeDownloader) -> None:
    job = import_video(admin_client, IDS[0])
    url = f"/api/import/jobs/{job['id']}"
    downloader = CancellingDownloader(
        fake, IDS[0], lambda: cast(None, admin_client.post(f"{url}/cancel").raise_for_status())
    )
    downloader.download_errors[IDS[0]] = [DownloadError("network_error", "Connection reset")]
    app_for(admin_client).state.downloader = downloader
    run_worker(admin_client)

    after = admin_client.get(url).json()
    assert (after["cancelled"], after["failed"], after["items"][0]["status"]) == (1, 0, "skipped")
    assert track_states(admin_client) == {}


def test_cancel_hands_a_song_over_to_the_import_that_waits_for_it(
    admin_client: TestClient, fake: FakeDownloader, client_factory: Callable[[str, str], TestClient]
) -> None:
    job = import_playlist(admin_client)
    bob = client_factory("bob", "user")
    other = import_video(bob, IDS[1])
    assert other["status"] == "done"  # it relies on the first import

    assert admin_client.post(f"/api/import/jobs/{job['id']}/cancel").status_code == 200

    assert track_states(admin_client) == {IDS[1]: "pending"}
    assert jobs(bob)[0]["status"] == "queued"
    run_worker(admin_client)
    assert track_states(admin_client) == {IDS[1]: "ready"}
    assert jobs(bob)[0]["status"] == "done"


def test_cancelled_second_attempt_leaves_the_first_failure(
    admin_client: TestClient, fake: FakeDownloader
) -> None:
    fail(fake, IDS[0])
    first = import_video(admin_client, IDS[0])
    run_worker(admin_client)
    second = import_video(admin_client, IDS[0])

    assert admin_client.post(f"/api/import/jobs/{second['id']}/cancel").status_code == 200

    assert track_states(admin_client) == {IDS[0]: "failed"}
    shown = jobs(admin_client)
    assert [(job["id"], job["unresolved"]) for job in shown] == [(first["id"], 1)]


# --- archive --------------------------------------------------------------------------------------------


def test_archive_and_clear(admin_client: TestClient, fake: FakeDownloader) -> None:
    done = import_video(admin_client, IDS[0])
    fail(fake, IDS[1])
    failed = import_video(admin_client, IDS[1])
    run_worker(admin_client)

    # "Archive all" leaves what still needs the user.
    assert admin_client.post("/api/import/archive").status_code == 204
    assert [job["id"] for job in jobs(admin_client)] == [failed["id"]]
    assert [job["id"] for job in jobs(admin_client, "/api/import/archive")] == [done["id"]]

    assert admin_client.post(f"/api/import/jobs/{failed['id']}/archive").status_code == 204
    assert jobs(admin_client) == []
    assert len(jobs(admin_client, "/api/import/archive?limit=1")) == 1
    # The overview of the admin still has everything.
    assert len(jobs(admin_client, "/api/import/jobs?scope=all")) == 2

    # Trying again brings it back.
    fail(fake, IDS[1])
    assert admin_client.post(f"/api/import/jobs/{failed['id']}/retry").json()["archived_at"] is None
    run_worker(admin_client)
    assert [job["id"] for job in jobs(admin_client)] == [failed["id"]]
    assert admin_client.post(f"/api/import/jobs/{failed['id']}/archive").status_code == 204

    assert admin_client.delete("/api/import/archive").status_code == 204
    assert jobs(admin_client, "/api/import/archive") == []
    assert track_states(admin_client) == {IDS[0]: "ready"}


def test_archive_is_private(
    admin_client: TestClient, fake: FakeDownloader, client_factory: Callable[[str, str], TestClient]
) -> None:
    import_video(admin_client, IDS[0])
    run_worker(admin_client)
    bob = client_factory("bob", "user")
    assert bob.post("/api/import/archive").status_code == 204
    assert len(jobs(admin_client)) == 1
    assert admin_client.post("/api/import/archive").status_code == 204
    assert bob.delete("/api/import/archive").status_code == 204
    assert jobs(bob, "/api/import/archive") == []
    assert len(jobs(admin_client, "/api/import/archive")) == 1


def tick(client: TestClient, hours: float) -> None:
    scheduler = Scheduler(app_for(client).state)
    scheduler._cleanup(utcnow() + timedelta(hours=hours))


def test_finished_imports_are_archived_after_a_day(admin_client: TestClient, fake: FakeDownloader) -> None:
    done = import_video(admin_client, IDS[0])
    fail(fake, IDS[1])
    failed = import_video(admin_client, IDS[1])
    run_worker(admin_client)
    queued = import_video(admin_client, IDS[2])

    tick(admin_client, 23)
    assert len(jobs(admin_client)) == 3
    tick(admin_client, 25)
    assert [job["id"] for job in jobs(admin_client)] == [queued["id"], failed["id"]]
    assert [job["id"] for job in jobs(admin_client, "/api/import/archive")] == [done["id"]]


@pytest.mark.parametrize(("duration", "settled"), [(3, True), (60, False), (None, False)])
def test_failure_is_settled_when_the_song_came_from_elsewhere(
    admin_client: TestClient, fake: FakeDownloader, settings: Settings, duration: int | None, settled: bool
) -> None:
    fail(fake, IDS[0])
    import_video(admin_client, IDS[0])
    run_worker(admin_client)
    with db_session(admin_client) as db:
        failed = db.scalars(select(Track)).one()
        failed.duration_s = duration
        found = create_track(db, settings, "bbbbbbbbbb1", failed.title, "ARTIST", with_file=False)
        found.duration_s = 4
        db.commit()

    tick(admin_client, 0)
    assert (jobs(admin_client) == []) is settled


def test_failure_is_settled_when_the_track_is_gone(admin_client: TestClient, fake: FakeDownloader) -> None:
    fail(fake, IDS[0])
    job = import_video(admin_client, IDS[0])
    run_worker(admin_client)
    assert admin_client.delete(f"/api/tracks/{job['items'][0]['track_id']}").status_code == 204
    after = admin_client.get(f"/api/import/jobs/{job['id']}").json()
    assert (after["failed"], after["unresolved"], after["items"][0]["unresolved"]) == (1, 0, False)


def test_changes_are_announced(admin_client: TestClient, fake: FakeDownloader) -> None:
    fail(fake, IDS[0], IDS[1], IDS[2])
    job = import_playlist(admin_client)
    run_worker(admin_client)
    published: list[Any] = []
    bus = app_for(admin_client).state.events
    bus.publish = published.append

    assert admin_client.delete(f"/api/import/jobs/{job['id']}").status_code == 204

    tracks = [event.data["status"] for event in published if event.type == "track"]
    assert tracks == ["deleted"] * 3
    topics = {event.data["topic"]: event for event in published if event.type == "changed"}
    assert set(topics) == {"jobs", "playlists"}
    assert topics["jobs"].private is False  # admins see the jobs of all users
    with db_session(admin_client) as db:
        assert db.scalars(select(ImportJob)).all() == []
