"""Replace the YouTube source of a track tests."""

import asyncio
from collections.abc import Iterator
from datetime import timedelta
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from homejam import paths
from homejam.events import Event
from homejam.models import (
    ImportJob,
    ImportJobItem,
    Like,
    PlayHistory,
    Playlist,
    PlaylistTrack,
    SpotifyTrackMatch,
    Track,
    User,
    utcnow,
)
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track

OLD_ID = "oldvid00001"
NEW_ID = "newvid00001"
OTHER_ID = "othvid00001"
PLAYLIST_URL = "https://www.youtube.com/playlist?list=PLreplace0001"


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


@pytest.fixture
def db(client: TestClient) -> Iterator[Session]:
    with app_for(client).state.sessionmaker() as session:
        yield session


def admin_id(db: Session) -> int:
    user = db.scalar(select(User).where(User.username == "admin"))
    assert user is not None
    return user.id


def video_url(youtube_id: str) -> str:
    return f"https://www.youtube.com/watch?v={youtube_id}"


class EventRecorder:
    def __init__(self) -> None:
        self.events: list[Event] = []

    def publish(self, event: Event) -> None:
        self.events.append(event)


class FakeWorker:
    def __init__(self) -> None:
        self.wakes = 0

    def wake(self) -> None:
        self.wakes += 1


def use_fake_downloader(client: TestClient, youtube_ids: list[str]) -> FakeDownloader:
    fake = FakeDownloader()
    for youtube_id in youtube_ids:
        fake.videos[youtube_id] = fake_video(
            youtube_id,
            title="New Source Title",
            channel="New Channel",
            duration_s=7,
        )
    app_for(client).state.downloader = fake
    return fake


def track_snapshot(db: Session, track_id: int) -> tuple[Any, ...]:
    db.expire_all()
    track = db.get(Track, track_id)
    assert track is not None
    return (
        track.youtube_id,
        track.status,
        track.title,
        track.artist_id,
        track.album_id,
        track.file_path,
        track.file_size,
        track.codec,
        track.bitrate,
        track.loudness_lufs,
        track.gain_db,
        track.error_code,
        track.error,
        track.cover_id,
        track.duration_s,
        track.source_title,
        track.source_channel,
        track.needs_metadata,
    )


def table_counts(db: Session) -> tuple[int, int]:
    return (
        len(db.scalars(select(ImportJob)).all()),
        len(db.scalars(select(ImportJobItem)).all()),
    )


def test_replace_source_updates_track_deletes_files_keeps_relations_and_creates_job(
    admin_client: TestClient, db: Session
) -> None:
    settings = app_for(admin_client).state.settings
    user_id = admin_id(db)
    track = create_track(
        db,
        settings,
        OLD_ID,
        title="Edited Title",
        artist="Keep Artist",
        album="Keep Album",
        added_by=user_id,
    )
    track.file_size = 4321
    track.codec = "aac"
    track.bitrate = 128
    track.loudness_lufs = -12.5
    track.gain_db = 2.0
    track.duration_s = 99
    track.error_code = "old_code"
    track.error = "old error"
    track.needs_metadata = True
    playlist1 = Playlist(
        owner_id=user_id,
        name="One",
        description="",
        visibility="private",
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    playlist2 = Playlist(
        owner_id=user_id,
        name="Two",
        description="",
        visibility="private",
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    db.add_all([playlist1, playlist2])
    db.flush()
    db.add_all(
        [
            PlaylistTrack(
                playlist_id=playlist1.id,
                track_id=track.id,
                position=0,
                added_by=user_id,
                added_at=utcnow(),
            ),
            PlaylistTrack(
                playlist_id=playlist2.id,
                track_id=track.id,
                position=2,
                added_by=user_id,
                added_at=utcnow(),
            ),
            Like(user_id=user_id, track_id=track.id, created_at=utcnow()),
            PlayHistory(user_id=user_id, track_id=track.id, played_at=utcnow(), played_ms=30000),
        ]
    )
    db.commit()
    track_id = track.id
    old_audio = paths.absolute(settings, track.file_path or "")
    old_cover_600 = paths.absolute(settings, paths.cover_rel_path(OLD_ID, 600))
    old_cover_120 = paths.absolute(settings, paths.cover_rel_path(OLD_ID, 120))
    assert old_audio.exists() and old_cover_600.exists() and old_cover_120.exists()
    use_fake_downloader(admin_client, [NEW_ID])

    response = admin_client.post(f"/api/tracks/{track_id}/source", json={"url": video_url(NEW_ID)})

    assert response.status_code == 200
    body = response.json()
    assert body["id"] == track_id
    assert body["youtube_id"] == NEW_ID
    assert body["status"] == "pending"
    assert body["title"] == "Edited Title"
    assert body["artist"]["name"] == "Keep Artist"
    assert body["album"]["title"] == "Keep Album"
    assert body["has_cover"] is False
    assert body["liked"] is True
    assert not old_audio.exists()
    assert not old_cover_600.exists()
    assert not old_cover_120.exists()

    db.expire_all()
    updated = db.get(Track, track_id)
    assert updated is not None
    assert updated.id == track_id
    assert updated.youtube_id == NEW_ID
    assert updated.status == "pending"
    assert updated.title == "Edited Title"
    assert updated.artist.name == "Keep Artist"
    assert updated.album is not None and updated.album.title == "Keep Album"
    assert updated.file_path is None
    assert updated.file_size is None
    assert updated.codec is None
    assert updated.bitrate is None
    assert updated.loudness_lufs is None
    assert updated.gain_db is None
    assert updated.error_code is None
    assert updated.error is None
    assert updated.cover_id is None
    assert updated.cover_hue is None
    assert updated.duration_s == 7
    assert updated.source_title == "New Source Title"
    assert updated.source_channel == "New Channel"
    assert updated.needs_metadata is False

    assert db.scalar(select(Like).where(Like.user_id == user_id, Like.track_id == track_id)) is not None
    assert (
        db.scalar(select(PlayHistory).where(PlayHistory.user_id == user_id, PlayHistory.track_id == track_id))
        is not None
    )
    playlist_entries = db.scalars(select(PlaylistTrack).where(PlaylistTrack.track_id == track_id)).all()
    assert {(entry.playlist_id, entry.position) for entry in playlist_entries} == {
        (playlist1.id, 0),
        (playlist2.id, 2),
    }

    jobs = db.scalars(select(ImportJob)).all()
    assert len(jobs) == 1
    job = jobs[0]
    assert job.user_id == user_id
    assert job.url == video_url(NEW_ID)
    assert job.type == "video"
    assert job.title == "Edited Title"
    assert job.status == "queued"
    assert job.total == 1
    assert job.done == 0
    assert job.failed == 0
    assert job.skipped == 0
    assert job.playlist_id is None
    items = db.scalars(select(ImportJobItem)).all()
    assert len(items) == 1
    item = items[0]
    assert item.job_id == job.id
    assert item.position == 0
    assert item.youtube_id == NEW_ID
    assert item.title == "Edited Title"
    assert item.track_id == track_id
    assert item.status == "queued"


def test_worker_downloads_new_source_and_keeps_edited_title(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(
        db,
        settings,
        OLD_ID,
        title="My Edited Title",
        artist="Artist",
        added_by=admin_id(db),
    )
    track_id = track.id
    old_audio = paths.absolute(settings, track.file_path or "")
    use_fake_downloader(admin_client, [NEW_ID])

    response = admin_client.post(f"/api/tracks/{track_id}/source", json={"url": video_url(NEW_ID)})
    assert response.status_code == 200

    asyncio.run(app_for(admin_client).state.worker.run_until_idle())

    new_audio = settings.data_dir / "audio" / NEW_ID[:2] / f"{NEW_ID}.m4a"
    new_cover_600 = paths.absolute(settings, paths.cover_rel_path(NEW_ID, 600))
    new_cover_120 = paths.absolute(settings, paths.cover_rel_path(NEW_ID, 120))
    assert new_audio.is_file()
    assert new_cover_600.is_file() and new_cover_120.is_file()
    assert not old_audio.exists()
    db.expire_all()
    updated = db.get(Track, track_id)
    assert updated is not None
    assert updated.id == track_id
    assert updated.youtube_id == NEW_ID
    assert updated.status == "ready"
    assert updated.title == "My Edited Title"
    assert updated.file_path == paths.audio_rel_path(NEW_ID)
    assert updated.file_size is not None and updated.file_size > 0
    assert updated.codec == "aac"
    assert updated.loudness_lufs is not None
    assert updated.gain_db is not None
    assert updated.cover_id == NEW_ID
    assert updated.error_code is None
    assert updated.error is None
    item = db.scalar(select(ImportJobItem).where(ImportJobItem.track_id == track_id))
    assert item is not None
    assert item.status == "done"


def test_any_user_can_replace_source(admin_client: TestClient, client_factory: Any, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    bob_client = client_factory("bob")
    track = create_track(db, settings, OLD_ID, title="Song", added_by=admin_id(db))
    track_id = track.id
    use_fake_downloader(admin_client, [NEW_ID])

    response = bob_client.post(f"/api/tracks/{track_id}/source", json={"url": video_url(NEW_ID)})

    assert response.status_code == 200
    body = response.json()
    assert body["id"] == track_id
    assert body["youtube_id"] == NEW_ID
    assert body["status"] == "pending"


def test_needs_choice_url_uses_its_video_id(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, OLD_ID, added_by=admin_id(db))
    track_id = track.id
    use_fake_downloader(admin_client, [NEW_ID])

    response = admin_client.post(
        f"/api/tracks/{track_id}/source",
        json={"url": f"{video_url(NEW_ID)}&list=PLreplace0001"},
    )

    assert response.status_code == 200
    assert response.json()["youtube_id"] == NEW_ID
    db.expire_all()
    job = db.scalar(select(ImportJob))
    assert job is not None
    assert job.url == video_url(NEW_ID)


def test_replace_source_rejects_invalid_requests_without_changes(
    admin_client: TestClient, db: Session
) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, OLD_ID, title="Keep", added_by=admin_id(db))
    track_id = track.id
    other = create_track(db, settings, OTHER_ID, title="Other", added_by=admin_id(db))
    db.expire_all()
    stored_track = db.get(Track, track_id)
    assert stored_track is not None
    old_audio = paths.absolute(settings, stored_track.file_path or "")
    old_cover_600 = paths.absolute(settings, paths.cover_rel_path(OLD_ID, 600))
    old_cover_120 = paths.absolute(settings, paths.cover_rel_path(OLD_ID, 120))
    snapshot = track_snapshot(db, track_id)
    counts = table_counts(db)
    use_fake_downloader(admin_client, [NEW_ID])

    cases = [
        (video_url(OLD_ID), 400, "same_source"),
        (video_url(OTHER_ID), 409, "source_in_use"),
        (PLAYLIST_URL, 400, "unsupported_url"),
        ("https://example.com/watch?v=" + NEW_ID, 400, "unsupported_url"),
        ("not a url", 400, "invalid_url"),
        (video_url("missingvid1"), 422, "video_unavailable"),
    ]
    for url, expected_status, code in cases:
        response = admin_client.post(f"/api/tracks/{track_id}/source", json={"url": url})
        assert response.status_code == expected_status, url
        error = response.json()["error"]
        assert error["code"] == code, url
        if code == "source_in_use":
            assert error["other_id"] == other.id
        assert track_snapshot(db, track_id) == snapshot, url
        assert table_counts(db) == counts, url
        assert old_audio.exists() and old_cover_600.exists() and old_cover_120.exists(), url

    missing = admin_client.post("/api/tracks/999999/source", json={"url": video_url(NEW_ID)})
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "track_not_found"


def test_replace_source_rejects_busy_track_without_changes(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    use_fake_downloader(admin_client, [NEW_ID])
    for status, youtube_id in (("downloading", "busyvid0001"), ("processing", "busyvid0002")):
        track = create_track(db, settings, youtube_id, status=status, added_by=admin_id(db))
        track_id = track.id
        old_audio = paths.absolute(settings, track.file_path or "")
        snapshot = track_snapshot(db, track_id)
        counts = table_counts(db)

        response = admin_client.post(f"/api/tracks/{track_id}/source", json={"url": video_url(NEW_ID)})

        assert response.status_code == 409
        assert response.json()["error"]["code"] == "track_busy"
        assert track_snapshot(db, track_id) == snapshot
        assert table_counts(db) == counts
        assert old_audio.exists()


def test_replace_source_skips_queued_items_and_unlinks_failed_items(
    admin_client: TestClient, db: Session
) -> None:
    settings = app_for(admin_client).state.settings
    user_id = admin_id(db)
    track = create_track(db, settings, OLD_ID, title="Track", added_by=user_id)
    track_id = track.id
    queued_job = ImportJob(
        user_id=user_id,
        url=video_url(OLD_ID),
        type="video",
        title="Track",
        status="queued",
        total=1,
        done=0,
        failed=0,
        skipped=0,
        created_at=utcnow(),
    )
    failed_job = ImportJob(
        user_id=user_id,
        url=video_url(OLD_ID),
        type="video",
        title="Track",
        status="failed",
        total=1,
        done=0,
        failed=1,
        skipped=0,
        created_at=utcnow(),
        finished_at=utcnow(),
    )
    done_job = ImportJob(
        user_id=user_id,
        url=video_url(OLD_ID),
        type="video",
        title="Track",
        status="done",
        total=1,
        done=1,
        failed=0,
        skipped=0,
        created_at=utcnow(),
        finished_at=utcnow(),
    )
    db.add_all([queued_job, failed_job, done_job])
    db.flush()
    queued_item = ImportJobItem(
        job_id=queued_job.id,
        position=0,
        youtube_id=OLD_ID,
        title="Track",
        track_id=track_id,
        status="queued",
    )
    failed_item = ImportJobItem(
        job_id=failed_job.id,
        position=0,
        youtube_id=OLD_ID,
        title="Track",
        track_id=track_id,
        status="failed",
        error_code="video_unavailable",
        error="Gone",
    )
    done_item = ImportJobItem(
        job_id=done_job.id,
        position=0,
        youtube_id=OLD_ID,
        title="Track",
        track_id=track_id,
        status="done",
        progress=1.0,
        attempts=1,
    )
    db.add_all([queued_item, failed_item, done_item])
    db.commit()
    queued_job_id = queued_job.id
    failed_job_id = failed_job.id
    queued_item_id = queued_item.id
    failed_item_id = failed_item.id
    done_item_id = done_item.id
    done_job_id = done_job.id
    use_fake_downloader(admin_client, [NEW_ID])

    response = admin_client.post(f"/api/tracks/{track_id}/source", json={"url": video_url(NEW_ID)})
    assert response.status_code == 200

    db.expire_all()
    queued_item_after = db.get(ImportJobItem, queued_item_id)
    assert queued_item_after is not None
    assert queued_item_after.status == "skipped"
    queued_job_after = db.get(ImportJob, queued_job_id)
    assert queued_job_after is not None
    assert queued_job_after.total == 1
    assert queued_job_after.skipped == 1
    assert queued_job_after.status == "failed"
    assert queued_job_after.finished_at is not None

    failed_item_after = db.get(ImportJobItem, failed_item_id)
    assert failed_item_after is not None
    assert failed_item_after.status == "failed"
    assert failed_item_after.track_id is None
    failed_job_after = db.get(ImportJob, failed_job_id)
    assert failed_job_after is not None
    assert failed_job_after.status == "failed"
    assert failed_job_after.failed == 1

    done_item_after = db.get(ImportJobItem, done_item_id)
    assert done_item_after is not None
    assert done_item_after.status == "done"
    assert done_item_after.track_id == track_id
    done_job_after = db.get(ImportJob, done_job_id)
    assert done_job_after is not None
    assert done_job_after.status == "done"


def test_replace_source_moves_spotify_matches(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, OLD_ID, added_by=admin_id(db))
    track_id = track.id
    old_time = utcnow() - timedelta(days=1)
    db.add(SpotifyTrackMatch(spotify_track_id="spotify-1", youtube_id=OLD_ID, updated_at=old_time))
    db.add(SpotifyTrackMatch(spotify_track_id="spotify-2", youtube_id=OTHER_ID, updated_at=old_time))
    db.commit()
    use_fake_downloader(admin_client, [NEW_ID])

    response = admin_client.post(f"/api/tracks/{track_id}/source", json={"url": video_url(NEW_ID)})
    assert response.status_code == 200

    db.expire_all()
    moved = db.get(SpotifyTrackMatch, "spotify-1")
    assert moved is not None
    assert moved.youtube_id == NEW_ID
    assert moved.updated_at > old_time
    untouched = db.get(SpotifyTrackMatch, "spotify-2")
    assert untouched is not None
    assert untouched.youtube_id == OTHER_ID
    assert untouched.updated_at == old_time


def test_replace_source_publishes_events_and_wakes_worker(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    user_id = admin_id(db)
    track = create_track(db, settings, OLD_ID, title="Track", added_by=user_id)
    track_id = track.id
    use_fake_downloader(admin_client, [NEW_ID])
    app = app_for(admin_client)
    recorder = EventRecorder()
    worker = FakeWorker()
    app.state.events = recorder
    app.state.worker = cast(Any, worker)

    response = admin_client.post(f"/api/tracks/{track_id}/source", json={"url": video_url(NEW_ID)})
    assert response.status_code == 200

    assert [event.type for event in recorder.events] == ["track", "job"]
    track_event, job_event = recorder.events
    assert track_event.user_id is None
    no_cover = {"cover_id": None, "cover_color": None}
    assert track_event.data == {"id": track_id, "youtube_id": NEW_ID, "status": "pending", **no_cover}
    assert job_event.user_id == user_id
    assert job_event.data["type"] == "video"
    assert job_event.data["status"] == "queued"
    assert job_event.data["total"] == 1
    assert job_event.data["id"] is not None
    assert worker.wakes == 1
