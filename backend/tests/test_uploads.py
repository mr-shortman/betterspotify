"""Own music files: upload, tags, songs that are already there, import and the worker."""

import asyncio
import contextlib
import os
import subprocess
import threading
import time
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from homejam import media, uploads
from homejam.api.uploads import receive_body
from homejam.config import Settings
from homejam.downloader import DownloadResult, ProgressCallback
from homejam.models import (
    ImportJobItem,
    Like,
    SpotifyTrackMatch,
    Track,
    Upload,
    UserSession,
    get_server_state,
    utcnow,
)
from homejam.uploads import read_metadata
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session
from tests.media_helpers import make_image, make_tone

YOUTUBE_ID = "dQw4w9WgXcQ"


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def run_worker(client: TestClient) -> None:
    asyncio.run(app_for(client).state.worker.run_until_idle())


def make_file(path: Path, *args: str, seconds: float = 3, cover: Path | None = None, **tags: str) -> Path:
    """A tagged audio file; the suffix picks the format, `args` are extra ffmpeg output options."""
    command = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"sine=duration={seconds}"]
    if cover is not None:
        command += ["-i", str(cover), "-map", "0:a", "-map", "1:v", "-disposition:v", "attached_pic"]
    for name, value in tags.items():
        command += ["-metadata", f"{name}={value}"]
    subprocess.run([*command, *args, str(path)], check=True, timeout=60)
    return path


def send(client: TestClient, file: Path, name: str | None = None) -> Any:
    return client.post("/api/uploads", params={"file_name": name or file.name}, content=file.read_bytes())


def upload(client: TestClient, file: Path, name: str | None = None) -> dict[str, Any]:
    response = send(client, file, name)
    assert response.status_code == 201, response.text
    return response.json()


def start_import(client: TestClient, **decisions: list[int]) -> dict[str, Any]:
    response = client.post("/api/uploads/import", json=decisions)
    assert response.status_code == 200, response.text
    return response.json()


def upload_files(settings: Settings) -> list[str]:
    return sorted(file.name for file in settings.uploads_dir.iterdir())


def track_by_title(client: TestClient, title: str) -> Track:
    with db_session(client) as db:
        track = db.scalars(select(Track).where(Track.title == title)).one()
        _ = track.artist, track.album, track.album.artist if track.album else None
        return track


# --- metadata -------------------------------------------------------------------------------------------


def test_metadata_from_tags() -> None:
    metadata = read_metadata(
        {
            "title": " Song\x00 A ",
            "artist": "First;Second",
            "album": "Album",
            "album_artist": "Band",
            "track": "3/12",
            "disc": "2/2",
            "date": "1997-05-21",
        },
        "whatever.mp3",
    )
    assert (metadata.title, metadata.artist, metadata.album) == ("Song A", "First", "Album")
    assert (metadata.album_artist, metadata.track_number, metadata.year) == ("Band", 1003, 1997)


@pytest.mark.parametrize(
    ("file_name", "title", "artist"),
    [
        ("01 - Artist - Title.mp3", "Title", "Artist"),
        ("Artist - Title.flac", "Title", "Artist"),
        ("07. Title.mp3", "Title", "Unknown artist"),
        ("07 Title.mp3", "Title", "Unknown artist"),
        ("99 Luftballons.mp3", "99 Luftballons", "Unknown artist"),
        ("my_song.ogg", "my song", "Unknown artist"),
        ("1999.mp3", "1999", "Unknown artist"),
        (".mp3", ".mp3", "Unknown artist"),
    ],
)
def test_metadata_from_file_name(file_name: str, title: str, artist: str) -> None:
    metadata = read_metadata({}, file_name)
    assert (metadata.title, metadata.artist) == (title, artist)


def test_metadata_ignores_useless_tags() -> None:
    metadata = read_metadata(
        {"title": "T", "artist": "A", "album_artist": "A", "track": "0", "date": "0"}, "x"
    )
    assert (metadata.album_artist, metadata.track_number, metadata.year) == (None, None, None)
    compilation = read_metadata({"title": "T", "artist": "A", "album": "Hits", "compilation": "1"}, "x")
    assert compilation.album_artist == "Various Artists"


# --- upload ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "args"),
    [
        ("a.mp3", ["-c:a", "libmp3lame"]),
        ("a.flac", []),
        ("a.ogg", ["-c:a", "libopus"]),
        ("a.wav", []),
        ("a.m4a", ["-c:a", "alac"]),
        ("a.wma", ["-c:a", "wmav2"]),
    ],
)
def test_formats(
    admin_client: TestClient, settings: Settings, tmp_path: Path, name: str, args: list[str]
) -> None:
    out = upload(admin_client, make_file(tmp_path / name, *args, title="Tone", artist="Sine", album="Waves"))
    assert (out["title"], out["artist"], out["album"], out["duration_s"]) == ("Tone", "Sine", "Waves", 3)
    assert out["file_name"] == name
    assert out["existing_track"] is None
    assert len(upload_files(settings)) == 1
    assert list((settings.data_dir / "tmp").iterdir()) == []


@pytest.mark.parametrize(
    "content",
    [
        b"",
        b"hello",
        b"#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\n/etc/hostname\n#EXT-X-ENDLIST\n",
        b"ffconcat version 1.0\nfile tone.flac\n",
    ],
)
def test_other_files_are_refused(
    admin_client: TestClient, settings: Settings, tmp_path: Path, content: bytes
) -> None:
    make_file(settings.data_dir / "tmp" / "tone.flac")
    file = tmp_path / "x.mp3"
    file.write_bytes(content)
    response = send(admin_client, file)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_audio"
    assert upload_files(settings) == []


def test_too_large_file(
    admin_client: TestClient, settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("homejam.api.uploads.MAX_FILE_BYTES", 1000)
    file = make_file(tmp_path / "a.flac")
    assert send(admin_client, file).status_code == 413
    # Without a Content-Length the size only shows while reading.
    response = admin_client.post("/api/uploads", params={"file_name": "a"}, content=iter([b"x" * 600] * 2))
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "too_large"
    assert list((settings.data_dir / "tmp").iterdir()) == []


def test_same_file_waits_once(admin_client: TestClient, tmp_path: Path) -> None:
    file = make_file(tmp_path / "a.mp3", title="T")
    assert upload(admin_client, file)["id"] == upload(admin_client, file, "copy.mp3")["id"]
    assert len(admin_client.get("/api/uploads").json()) == 1


def test_disk_reserve_during_upload(
    admin_client: TestClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("homejam.paths.has_space", lambda settings, incoming=0: incoming == 0)
    for body in (b"audio", iter([b"au", b"dio"])):
        response = admin_client.post("/api/uploads?file_name=a", content=body)
        assert response.status_code == 507
        assert response.json()["error"]["code"] == "storage_full"
    assert upload_files(settings) == []
    assert list((settings.data_dir / "tmp").iterdir()) == []


def test_busy_uploads_refuse_more_files(admin_client: TestClient, tmp_path: Path) -> None:
    slots = app_for(admin_client).state.upload_slots = threading.BoundedSemaphore(1)
    file = make_file(tmp_path / "a.mp3")
    with slots:
        assert send(admin_client, file).status_code == 429
    assert send(admin_client, file).status_code == 201
    assert slots.acquire(blocking=False)
    slots.release()


def test_session_ends_during_upload(
    admin_client: TestClient, settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def receive_then_revoke(*args: Any) -> None:
        await receive_body(*args)
        with db_session(admin_client) as db:
            db.execute(delete(UserSession))
            db.commit()

    monkeypatch.setattr("homejam.api.uploads.receive_body", receive_then_revoke)
    assert send(admin_client, make_file(tmp_path / "a.mp3")).status_code == 401
    assert not upload_files(settings)
    assert list((settings.data_dir / "tmp").iterdir()) == []


def test_uploads_belong_to_one_user(
    admin_client: TestClient, client_factory: Callable[..., TestClient], settings: Settings, tmp_path: Path
) -> None:
    file = make_file(tmp_path / "a.mp3", title="T")
    own = upload(admin_client, file)
    other = client_factory("bob")
    assert other.get("/api/uploads").json() == []
    assert other.patch(f"/api/uploads/{own['id']}", json={"title": "X"}).status_code == 404
    response = other.delete(f"/api/uploads/{own['id']}")
    assert (response.status_code, response.json()["error"]["code"]) == (404, "upload_not_found")

    # Both wait for the same file: it stays until the second one is gone.
    theirs = upload(other, file)
    assert admin_client.delete(f"/api/uploads/{own['id']}").status_code == 204
    assert len(upload_files(settings)) == 1
    assert other.delete(f"/api/uploads/{theirs['id']}").status_code == 204
    assert upload_files(settings) == []


def test_upload_needs_login(client: TestClient) -> None:
    assert client.post("/api/uploads", params={"file_name": "a"}, content=b"x").status_code == 401


def test_edit_and_delete_all(admin_client: TestClient, settings: Settings, tmp_path: Path) -> None:
    first = upload(admin_client, make_file(tmp_path / "a.mp3", album="Old"))
    upload(admin_client, make_file(tmp_path / "b.mp3", seconds=2))
    body = {"title": " New ", "artist": "Someone", "album": None, "year": 2001}
    changed = admin_client.patch(f"/api/uploads/{first['id']}", json=body).json()
    assert (changed["title"], changed["artist"], changed["album"], changed["year"]) == (
        "New",
        "Someone",
        None,
        2001,
    )
    assert admin_client.patch(f"/api/uploads/{first['id']}", json={"title": " "}).status_code == 422
    assert admin_client.delete("/api/uploads").status_code == 204
    assert admin_client.get("/api/uploads").json() == []
    assert upload_files(settings) == []


# --- import ---------------------------------------------------------------------------------------------


def test_import_new_song(admin_client: TestClient, settings: Settings, tmp_path: Path) -> None:
    cover = make_image(tmp_path / "cover.png", 300, 200)
    file = make_file(
        tmp_path / "a.flac",
        "-ar",
        "96000",
        cover=cover,
        title="Tone",
        artist="Sine",
        album="Waves",
        album_artist="Band",
        comment="private-comment",
        track="4",
        date="1999",
    )
    upload(admin_client, file)
    result = start_import(admin_client)
    assert result["waiting"] == 0
    assert (result["job"]["title"], result["job"]["type"], result["job"]["url"]) == (
        "Tone",
        "video",
        "upload:",
    )
    assert admin_client.get("/api/uploads").json() == []
    run_worker(admin_client)

    track = track_by_title(admin_client, "Tone")
    assert track.album is not None
    assert (track.status, track.uploaded, track.cover_id, track.track_number) == (
        "ready",
        True,
        track.youtube_id,
        4,
    )
    assert (track.artist.name, track.album.title, track.album.artist.name, track.year) == (
        "Sine",
        "Waves",
        "Band",
        1999,
    )
    assert (track.codec, track.duration_s, track.source_title) == ("aac", 3, "a.flac")
    assert track.gain_db is not None
    assert len(track.youtube_id) == 11
    assert upload_files(settings) == []
    stream = admin_client.get(f"/api/tracks/{track.id}/stream")
    assert stream.status_code == 200
    assert b"private-comment" not in stream.content
    assert {"cookie", "authorization"} <= set(stream.headers["vary"].lower().split(", "))
    assert admin_client.get(f"/api/covers/{track.youtube_id}").status_code == 200
    assert admin_client.get(f"/api/tracks/{track.id}").json()["uploaded"] is True
    assert admin_client.get("/api/tracks", params={"query": "tone"}).json()["items"][0]["id"] == track.id
    with db_session(admin_client) as db:
        assert get_server_state(db, "last_download_success_at") is None

    again = send(admin_client, file)
    assert (again.status_code, again.json()["error"]["code"]) == (409, "already_in_library")
    assert again.json()["error"]["other_id"] == track.id


def test_album_in_order(admin_client: TestClient, tmp_path: Path) -> None:
    for number in (2, 1, 3):
        tags: dict[str, Any] = {"title": f"Song {number}", "artist": "A", "album": "B", "track": str(number)}
        upload(admin_client, make_file(tmp_path / f"{number}.mp3", seconds=number, **tags))
    job = start_import(admin_client)["job"]
    assert (job["title"], job["type"], job["total"]) == ("A - B", "playlist", 3)
    assert [item["title"] for item in job["items"]] == ["Song 1", "Song 2", "Song 3"]


def test_own_files_have_their_own_limit(
    admin_client: TestClient, settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings.max_parallel_downloads = 1
    settings.max_parallel_uploads = 2
    app = app_for(admin_client)
    lock = threading.Lock()
    running = {"download": 0, "own file": 0}
    most = {"download": 0, "own file": 0, "together": 0}
    process_item = app.state.worker.process_item

    def counted(item_id: int) -> None:
        with db_session(admin_client) as db:
            item = db.get(ImportJobItem, item_id)
            assert item is not None
            kind = "download" if item.youtube_id in fake.videos else "own file"
        with lock:
            running[kind] += 1
            most[kind] = max(most[kind], running[kind])
            most["together"] = max(most["together"], sum(running.values()))
        time.sleep(0.3)
        process_item(item_id)
        with lock:
            running[kind] -= 1

    fake = FakeDownloader()
    app.state.downloader = fake
    for youtube_id in (YOUTUBE_ID, "aN3nP1MbKo0"):
        fake.videos[youtube_id] = fake_video(youtube_id)
        body = {"url": f"https://www.youtube.com/watch?v={youtube_id}", "mode": "video"}
        assert admin_client.post("/api/import", json=body).status_code == 201
    for number in (1, 2, 3, 4):
        upload(admin_client, make_file(tmp_path / f"{number}.mp3", seconds=number, title=f"Song {number}"))
    start_import(admin_client)

    monkeypatch.setattr(app.state.worker, "process_item", counted)
    run_worker(admin_client)
    assert most == {"download": 1, "own file": 2, "together": 3}
    with db_session(admin_client) as db:
        assert set(db.scalars(select(ImportJobItem.status))) == {"done"}


def test_own_file_starts_while_a_download_runs(admin_client: TestClient, tmp_path: Path) -> None:
    app = app_for(admin_client)
    release = threading.Event()

    class BlockedDownloader(FakeDownloader):
        def download(self, video_id: str, work_dir: Path, progress: ProgressCallback) -> DownloadResult:
            assert release.wait(30)
            return super().download(video_id, work_dir, progress)

    fake = BlockedDownloader()
    fake.videos[YOUTUBE_ID] = fake_video(YOUTUBE_ID)
    app.state.downloader = fake
    body = {"url": f"https://www.youtube.com/watch?v={YOUTUBE_ID}", "mode": "video"}
    assert admin_client.post("/api/import", json=body).status_code == 201
    file = make_file(tmp_path / "a.mp3", title="Own", artist="A")

    def statuses() -> dict[str, str]:
        with db_session(admin_client) as db:
            return {item.youtube_id: item.status for item in db.scalars(select(ImportJobItem))}

    async def until(condition: Callable[[], bool]) -> None:
        async with asyncio.timeout(20):
            while not condition():
                await asyncio.sleep(0.05)

    async def scenario() -> None:
        task = asyncio.create_task(app.state.worker.run())
        try:
            await until(lambda: statuses()[YOUTUBE_ID] == "downloading")
            upload(admin_client, file)
            start_import(admin_client)
            await until(lambda: "done" in statuses().values())
            assert statuses()[YOUTUBE_ID] == "downloading"
            release.set()
            await until(lambda: set(statuses().values()) == {"done"})
        finally:
            release.set()
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    asyncio.run(scenario())


def test_transcodes_with_256_kbit(tmp_path: Path) -> None:
    source = tmp_path / "noise.wav"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anoisesrc=d=5:r=96000", "-ac", "6", str(source)],
        check=True,
        timeout=60,
    )
    target = tmp_path / "out.m4a"
    media.to_m4a(source, target, 256)
    assert (media.probe_audio(target).bitrate_kbps or 0) > 200
    probe = ["ffprobe", "-v", "error", "-show_entries", "stream=sample_rate,channels", "-of", "csv=p=0"]
    output = subprocess.run([*probe, str(target)], capture_output=True, text=True, timeout=60).stdout
    rate, channels = output.strip().split(",")
    assert int(rate) <= 48000
    assert int(channels) <= 2


def existing_song(client: TestClient, settings: Settings, **values: Any) -> int:
    """A YouTube track of 3 s, liked and remembered for a Spotify track."""
    with db_session(client) as db:
        track = create_track(db, settings, YOUTUBE_ID, title="Halo", artist="Beyoncé", album="Old")
        track.duration_s = 3
        for name, value in values.items():
            setattr(track, name, value)
        db.add(Like(user_id=1, track_id=track.id, created_at=utcnow()))
        db.add(SpotifyTrackMatch(spotify_track_id="s1", youtube_id=YOUTUBE_ID, updated_at=utcnow()))
        db.commit()
        return track.id


def test_existing_song_waits_for_a_decision(
    admin_client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    track_id = existing_song(admin_client, settings)
    out = upload(
        admin_client, make_file(tmp_path / "a.mp3", title="Halo (Remastered)", artist="Beyonce feat. X")
    )
    assert out["existing_track"]["id"] == track_id
    assert out["existing_track"]["artist"] == "Beyoncé"
    upload(admin_client, make_file(tmp_path / "b.mp3", title="Other", artist="Beyoncé"))

    result = start_import(admin_client)
    assert result["waiting"] == 1
    assert [item["title"] for item in result["job"]["items"]] == ["Other"]
    assert [entry["id"] for entry in admin_client.get("/api/uploads").json()] == [out["id"]]
    assert start_import(admin_client) == {"job": None, "waiting": 1}

    assert start_import(admin_client, skip=[out["id"]]) == {"job": None, "waiting": 0}
    run_worker(admin_client)
    assert upload_files(settings) == []
    assert track_by_title(admin_client, "Halo").youtube_id == YOUTUBE_ID


@pytest.mark.parametrize(
    "tags",
    [
        {"title": "Halo", "artist": "Someone else"},
        {"title": "Halo (Live)", "artist": "Beyoncé"},
    ],
)
def test_other_songs_are_new(
    admin_client: TestClient, settings: Settings, tmp_path: Path, tags: dict[str, Any]
) -> None:
    existing_song(admin_client, settings)
    assert upload(admin_client, make_file(tmp_path / "a.mp3", **tags))["existing_track"] is None


def test_length_decides(admin_client: TestClient, settings: Settings, tmp_path: Path) -> None:
    existing_song(admin_client, settings, duration_s=9)
    out = upload(admin_client, make_file(tmp_path / "a.mp3", title="Halo", artist="Beyoncé"))
    assert out["existing_track"] is None


def test_replace_keeps_everything_but_the_audio(
    admin_client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    track_id = existing_song(admin_client, settings)
    old_cover = (settings.covers_dir / f"{YOUTUBE_ID}_600.jpg").read_bytes()
    cover = make_image(tmp_path / "cover.png", 100, 100)
    file = make_file(tmp_path / "a.flac", cover=cover, seconds=4, title="HALO", artist="Beyoncé", album="New")
    out = upload(admin_client, file)
    start_import(admin_client, replace=[out["id"]])
    # The old audio plays until the new one is ready.
    assert admin_client.get(f"/api/tracks/{track_id}").json()["status"] == "ready"
    run_worker(admin_client)

    track = admin_client.get(f"/api/tracks/{track_id}").json()
    assert (track["status"], track["title"], track["album"]["title"]) == ("ready", "Halo", "Old")
    assert (track["uploaded"], track["liked"], track["duration_s"]) == (True, True, 4)
    new_id = track["youtube_id"]
    assert new_id != YOUTUBE_ID
    assert track["cover_id"] == YOUTUBE_ID
    assert admin_client.get(f"/api/covers/{YOUTUBE_ID}").content == old_cover
    # The one in the file can be chosen instead.
    choices = admin_client.get(f"/api/tracks/{track_id}/covers").json()
    assert [choice["cover_id"] for choice in choices] == [new_id, YOUTUBE_ID]
    assert not (settings.data_dir / "audio" / "dQ" / f"{YOUTUBE_ID}.m4a").exists()
    assert upload_files(settings) == []
    with db_session(admin_client) as db:
        match = db.get(SpotifyTrackMatch, "s1")
        assert match is not None
        assert match.youtube_id == new_id
        assert len(db.scalars(select(Track)).all()) == 1


def break_audio(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(*_args: object) -> None:
        raise media.MediaError("broken")

    monkeypatch.setattr(media, "to_m4a", fail)


def test_failed_replacement_keeps_the_old_audio(
    admin_client: TestClient, settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    track_id = existing_song(admin_client, settings)
    out = upload(admin_client, make_file(tmp_path / "a.mp3", title="Halo", artist="Beyoncé"))
    job = start_import(admin_client, replace=[out["id"]])["job"]
    with monkeypatch.context() as patch:
        break_audio(patch)
        run_worker(admin_client)
    item = admin_client.get(f"/api/import/jobs/{job['id']}").json()["items"][0]
    assert (item["status"], item["error_code"]) == ("failed", "processing_failed")
    track = admin_client.get(f"/api/tracks/{track_id}").json()
    assert (track["status"], track["youtube_id"], track["error_code"]) == ("ready", YOUTUBE_ID, None)
    assert admin_client.get(f"/api/tracks/{track_id}/stream").status_code == 200

    # The file is still there, so that another try can use it.
    assert admin_client.post(f"/api/import/jobs/{job['id']}/retry").json()["items"][0]["status"] == "queued"
    run_worker(admin_client)
    assert admin_client.get(f"/api/tracks/{track_id}").json()["youtube_id"] != YOUTUBE_ID
    assert upload_files(settings) == []


def test_failed_new_song_can_be_retried(
    admin_client: TestClient, settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    file = make_file(tmp_path / "a.mp3", title="New")
    upload(admin_client, file)
    job = start_import(admin_client)["job"]
    with monkeypatch.context() as patch:
        break_audio(patch)
        run_worker(admin_client)
    assert track_by_title(admin_client, "New").status == "failed"

    # The same file again resets the track instead of making a second one.
    upload(admin_client, file)
    second = start_import(admin_client)["job"]
    assert second["id"] != job["id"]
    run_worker(admin_client)
    assert track_by_title(admin_client, "New").status == "ready"
    assert upload_files(settings) == []


def test_replacing_a_track_that_is_still_queued(
    admin_client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    fake = FakeDownloader()
    fake.videos[YOUTUBE_ID] = fake_video(YOUTUBE_ID, title="Beyoncé - Halo")
    app_for(admin_client).state.downloader = fake
    url = f"https://www.youtube.com/watch?v={YOUTUBE_ID}"
    old_job = admin_client.post("/api/import", json={"url": url, "mode": "video"}).json()
    out = upload(admin_client, make_file(tmp_path / "a.mp3", title="Halo", artist="Beyoncé"))
    start_import(admin_client, replace=[out["id"]])
    run_worker(admin_client)
    assert ("download", YOUTUBE_ID) not in fake.calls
    old_item = admin_client.get(f"/api/import/jobs/{old_job['id']}").json()["items"][0]
    assert old_item["status"] == "skipped"
    track = track_by_title(admin_client, "Halo")
    assert (track.status, track.uploaded) == ("ready", True)


def test_failed_download_takes_the_file_without_a_question(
    admin_client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    with db_session(admin_client) as db:
        failed = create_track(
            db, settings, YOUTUBE_ID, title="Halo", artist="Beyoncé", status="failed", with_file=False
        )
        failed.duration_s = 3
        failed.error_code = "bot_detected"
        db.add(Like(user_id=1, track_id=failed.id, created_at=utcnow()))
        db.commit()
    tags: dict[str, Any] = {"title": "Halo ft. X", "artist": "Beyoncé", "album": "New", "track": "5"}
    cover = make_image(tmp_path / "cover.png", 100, 100)
    file = make_file(tmp_path / "a.mp3", cover=cover, date="2008", **tags)
    assert upload(admin_client, file)["existing_track"] is None
    result = start_import(admin_client)
    assert (result["waiting"], result["job"]["total"]) == (0, 1)
    assert admin_client.get(f"/api/tracks/{failed.id}").json()["status"] == "pending"
    run_worker(admin_client)

    track = track_by_title(admin_client, "Halo")
    assert track.album is not None
    assert (track.id, track.status, track.error_code, track.cover_id) == (
        failed.id,
        "ready",
        None,
        track.youtube_id,
    )
    assert (track.album.title, track.track_number, track.year) == ("New", 5, 2008)
    assert admin_client.get(f"/api/tracks/{failed.id}").json()["liked"] is True
    assert admin_client.get("/api/tracks", params={"query": "new"}).json()["items"][0]["id"] == failed.id
    with db_session(admin_client) as db:
        assert len(db.scalars(select(Track)).all()) == 1


def test_asks_when_a_playable_track_exists_besides_a_failed_one(
    admin_client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    with db_session(admin_client) as db:
        failed = create_track(
            db, settings, "failed00001", title="Halo", artist="Beyoncé", status="failed", with_file=False
        )
        failed.duration_s = 3
        db.commit()
    playable = existing_song(admin_client, settings, duration_s=5)
    out = upload(admin_client, make_file(tmp_path / "a.mp3", title="Halo", artist="Beyoncé"))
    assert out["existing_track"]["id"] == playable


def test_busy_track_keeps_the_upload_waiting(
    admin_client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    existing_song(admin_client, settings, status="downloading")
    first = upload(admin_client, make_file(tmp_path / "a.mp3", title="Halo", artist="Beyoncé"))
    assert start_import(admin_client, replace=[first["id"]]) == {"job": None, "waiting": 1}


def test_two_files_of_one_new_song(admin_client: TestClient, tmp_path: Path) -> None:
    """The second one meets the track of the first one, so the user is asked about it."""
    for name in ("a.mp3", "b.flac"):
        upload(admin_client, make_file(tmp_path / name, title="Twice", artist="A"))
    result = start_import(admin_client)
    assert (result["job"]["total"], result["waiting"]) == (1, 1)
    [left] = admin_client.get("/api/uploads").json()
    assert left["existing_track"]["title"] == "Twice"
    # The first file is not processed yet: replacing has to wait.
    assert start_import(admin_client, replace=[left["id"]]) == {"job": None, "waiting": 1}


def test_same_file_of_two_users(
    admin_client: TestClient, client_factory: Callable[..., TestClient], settings: Settings, tmp_path: Path
) -> None:
    file = make_file(tmp_path / "a.mp3", title="Shared", artist="A")
    other = client_factory("bob")
    upload(admin_client, file)
    upload(other, file)
    start_import(admin_client)
    run_worker(admin_client)
    assert len(upload_files(settings)) == 1
    result = start_import(other)
    assert [item["status"] for item in result["job"]["items"]] == ["reused"]
    assert upload_files(settings) == []


def test_replace_source_of_an_own_file(admin_client: TestClient, settings: Settings, tmp_path: Path) -> None:
    upload(admin_client, make_file(tmp_path / "a.mp3", title="Mine", artist="A"))
    start_import(admin_client)
    run_worker(admin_client)
    fake = FakeDownloader()
    fake.videos[YOUTUBE_ID] = fake_video(YOUTUBE_ID)
    app_for(admin_client).state.downloader = fake
    track = track_by_title(admin_client, "Mine")
    url = f"https://youtu.be/{YOUTUBE_ID}"
    assert admin_client.post(f"/api/tracks/{track.id}/source", json={"url": url}).json()["uploaded"] is False
    run_worker(admin_client)
    assert track_by_title(admin_client, "Mine").status == "ready"


def test_restart_during_a_replacement(admin_client: TestClient, settings: Settings, tmp_path: Path) -> None:
    track_id = existing_song(admin_client, settings)
    out = upload(admin_client, make_file(tmp_path / "a.mp3", title="Halo", artist="Beyoncé"))
    start_import(admin_client, replace=[out["id"]])
    worker = app_for(admin_client).state.worker
    assert worker.claim_next() is not None
    assert worker.recover() == 1
    assert admin_client.get(f"/api/tracks/{track_id}").json()["status"] == "ready"
    run_worker(admin_client)
    assert admin_client.get(f"/api/tracks/{track_id}").json()["uploaded"] is True


# --- cleanup and events ---------------------------------------------------------------------------------


def test_cleanup(
    admin_client: TestClient, settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = upload(admin_client, make_file(tmp_path / "old.mp3", title="Old"))
    upload(admin_client, make_file(tmp_path / "failed.mp3", title="Failed", seconds=2))
    with db_session(admin_client) as db:
        waiting = db.get(Upload, old["id"])
        assert waiting is not None
        db.delete(waiting)
        db.commit()
        break_audio(monkeypatch)
        start_import(admin_client)
        run_worker(admin_client)
        upload(admin_client, make_file(tmp_path / "new.mp3", title="New", seconds=1))
        assert len(upload_files(settings)) == 3

        # Fresh files stay: their upload may not be saved yet.
        assert uploads.clean_up(db, settings, utcnow() - timedelta(days=7)) == 0
        assert len(upload_files(settings)) == 3
        for file in settings.uploads_dir.iterdir():
            os.utime(file, (time.time() - 7200,) * 2)
        uploads.clean_up(db, settings, utcnow() - timedelta(days=7))
        needed = {
            *db.scalars(select(Upload.source_id)),
            *db.scalars(select(ImportJobItem.youtube_id).where(ImportJobItem.status == "failed")),
        }
        assert set(upload_files(settings)) == needed
        assert len(needed) == 2
        assert uploads.clean_up(db, settings, utcnow() + timedelta(days=1)) == 1
        assert len(upload_files(settings)) == 1


def test_changes_are_announced(admin_client: TestClient, tmp_path: Path) -> None:
    bus = app_for(admin_client).state.events

    def version() -> int:
        count: int = bus.versions(1, True)["uploads"]
        return count

    file = make_tone(tmp_path / "a.m4a")
    out = upload(admin_client, file)
    assert version() == 1
    admin_client.patch(f"/api/uploads/{out['id']}", json={"title": "X"})
    assert version() == 2
    start_import(admin_client)
    assert version() == 3
