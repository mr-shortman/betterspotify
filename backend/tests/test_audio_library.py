"""A local library, including disc reads, with no network or physical devices."""

import json
import os
import subprocess
import wave
from collections.abc import Callable
from pathlib import Path
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from homejam import cds, media, paths
from homejam import scanner as scanner_module
from homejam.config import Settings
from homejam.models import Track
from homejam.musicbrainz import MusicBrainz
from homejam.scanner import Scanner
from tests.helpers import create_track, db_session
from tests.test_uploads import make_file, run_worker, start_import, track_by_title, upload

MBID = "23af2cee-0c55-4654-bc11-000000000001"
OTHER = "23af2cee-0c55-4654-bc11-000000000002"


def scanner(app: FastAPI, settings: Settings, client: TestClient) -> Scanner:
    settings.import_user_id = client.get("/api/auth/me").json()["id"]
    state = app.state
    state.scanner = Scanner(settings, state.sessionmaker, state.events, state.worker, state.musicbrainz)
    return state.scanner


def test_private_original_and_cut(
    admin_client: TestClient,
    client_factory: Callable[[str, str], TestClient],
    settings: Settings,
    tmp_path: Path,
) -> None:
    c = admin_client
    other = client_factory("other", "user")
    file = make_file(
        tmp_path / "test.flac",
        "-ar",
        "96000",
        "-sample_fmt",
        "s32",
        title="Measurement",
        artist="Test",
        comment="my-private-tag",
        musicbrainz_trackid=MBID,
        isrc="US-ABC-24-00001",
    )
    pending = upload(c, file)
    source = pending["source_audio"]
    assert source["codec"] == "flac" and source["flac"] and source["lossless"]
    assert (source["sample_rate"], source["bit_depth"], source["channels"]) == (96000, 24, 1)
    assert source["size_bytes"] == file.stat().st_size
    assert c.post("/api/uploads/import", json={"private": True}).is_success
    run_worker(c)
    track = track_by_title(c, "Measurement")
    assert track.source_audio == source
    assert track.recording_id == MBID and track.isrc == "USABC2400001"
    original = paths.absolute(settings, paths.original_rel_path(track.youtube_id))
    assert original.read_bytes() == file.read_bytes()
    path = f"/api/tracks/{track.id}"
    assert c.get(path).json()["stream_codec"] == "aac"
    assert c.get(path + "/stream").headers["content-type"] == "audio/mp4"
    flac = path + "/stream.flac"
    response = c.get(flac + "?v=" + track.youtube_id)
    assert response.headers["content-type"] == "audio/flac"
    assert response.headers["cache-control"] == "private, no-store"
    assert response.content.startswith(b"fLaC") and b"my-private-tag" not in response.content
    part = c.get(flac, headers={"Range": "bytes=4-10"})
    assert part.status_code == 206 and part.content == response.content[4:11]
    assert c.get(flac + "?v=other").status_code == 404
    assert other.get(flac).status_code == 404
    assert other.get("/api/quality").json()["tracks"] == []
    assert other.post(f"/api/quality/{track.id}/identify").status_code == 404
    assert c.get("/api/quality?group=lossless").json()["counts"] == {"lossless": 1, "all": 1}
    cut = c.put(path + "/cut", json={"start_ms": 1000, "end_ms": 2500}).json()
    cut_file = paths.absolute(settings, paths.flac_rel_path(cut["youtube_id"]))
    assert media.duration_ms(cut_file) == 1500
    assert c.get(flac).content == cut_file.read_bytes()
    assert c.get(flac + "?v=" + track.youtube_id).status_code == 404
    assert original.read_bytes() == file.read_bytes()
    assert c.put(path + "/cut", json={"start_ms": 0}).is_success
    assert not cut_file.exists() and c.get(flac).content == response.content
    assert c.delete(path).status_code == 204
    assert not original.exists()
    assert not paths.absolute(settings, paths.flac_rel_path(track.youtube_id)).exists()


def test_folder_review_is_separate_and_resumes_after_restart(
    app: FastAPI,
    settings: Settings,
    admin_client: TestClient,
    tmp_path: Path,
    client_factory: Callable[[str, str], TestClient],
) -> None:
    c = admin_client
    other = client_factory("other", "user")
    with db_session(c) as db:
        legacy = create_track(db, settings, "oldsource", "Older", "Singer")
    assert c.get("/api/quality?group=unknown").json()["counts"] == {"unknown": 1, "all": 1}
    manual = upload(c, make_file(tmp_path / "own.mp3", title="Manual"))
    folder = tmp_path / "inbox"
    settings.import_folder = folder
    nested = folder / "album"
    nested.mkdir(parents=True)
    file = make_file(nested / "one.wav", title="New", artist="Singer")
    os.utime(file, (0, 0))
    (folder / "link.mp3").symlink_to(tmp_path / "own.mp3")
    (folder / "loop").symlink_to(folder)
    (folder / ".hidden.flac").write_bytes(file.read_bytes())
    # Ignore files that are still changing.
    fresh = make_file(folder / "two.flac", title="Older", artist="Singer")
    scan = scanner(app, settings, c)
    scan.scan()
    run_worker(c)
    assert file.exists() and track_by_title(c, "New").private_to == settings.import_user_id
    assert c.get("/api/uploads?automatic=true").json() == []
    assert other.get("/api/quality").json()["scanner"] is None
    os.utime(fresh, (0, 0))
    scan.scan()
    scan = scanner(app, settings, c)
    scan.scan()
    page = c.get("/api/quality").json()
    assert page["counts"] == {"unknown": 1, "lossless": 1, "all": 2}
    assert page["scanner"]["last_scan"] and page["scanner"]["private"]
    auto = c.get("/api/uploads?automatic=true").json()
    assert len(auto) == 1 and auto[0]["existing_track"]["id"] == legacy.id
    assert c.get("/api/quality/pending").json() == 1
    assert other.get("/api/quality/pending").json() == 0
    row = auto[0]
    path = f"/api/quality/uploads/{row['id']}"
    choice = dict(source_id=row["source_id"], track_id=legacy.id, version=legacy.youtube_id, private=False)
    assert other.post(path, json=choice).status_code == 404
    assert c.post(path, json=choice).status_code == 403
    assert c.post(path, json={**choice, "private": True}).status_code == 204
    run_worker(c)
    assert c.get("/api/quality/pending").json() == 0
    assert c.get("/api/uploads").json() == [manual]
    assert c.get("/api/uploads?automatic=true").json() == []
    assert other.get("/api/quality").json()["counts"] == {"unknown": 1, "all": 1}
    assert c.get("/api/quality").json()["counts"]["lossless"] == 2
    new_id = track_by_title(c, "New").id
    assert c.get(f"/api/tracks/{new_id}/stream.flac").content.startswith(b"fLaC")
    assert c.delete(f"/api/tracks/{new_id}").status_code == 204
    scan.scan()
    with db_session(c) as db:
        assert db.scalar(select(Track).where(Track.title == "New")) is None
    make_file(file, title="Changed", artist="Singer")
    os.utime(file, (1, 1))
    scan.scan()
    assert track_by_title(c, "Changed").status == "pending"


def test_identify_and_replace_a_single_recording(
    app: FastAPI, settings: Settings, admin_client: TestClient, tmp_path: Path
) -> None:
    c = admin_client
    fetch = Mock(
        return_value=(
            200,
            json.dumps(
                {
                    "recordings": [
                        {"id": OTHER, "title": "Long version", "length": 220000},
                        {
                            "id": MBID,
                            "title": "Version",
                            "artist-credit": [{"name": "Singer"}],
                            "length": 3000,
                        },
                    ]
                }
            ).encode(),
        )
    )
    app.state.musicbrainz = MusicBrainz(fetch)
    old = make_file(tmp_path / "first.mp3", title="Song", artist="Singer", isrc="USABC2400001")
    upload(c, old)
    start_import(c)
    run_worker(c)
    track = track_by_title(c, "Song")
    assert c.get(f"/api/tracks/{track.id}/stream.flac").status_code == 404
    assert c.get("/api/quality?group=lossy").json()["counts"] == {"lossy": 1, "all": 1}
    fetch.assert_not_called()
    route = f"/api/quality/{track.id}"
    for _ in range(2):
        matches = c.post(route + "/identify").json()
        assert matches[0]["id"] == MBID and matches[0]["artist"] == "Singer"
    fetch.assert_called_once()
    url = urlsplit(fetch.call_args.args[1])
    assert url.hostname == "musicbrainz.org" and parse_qs(url.query)["query"] == ["isrc:USABC2400001"]
    assert c.post(route + "/recording", json={"version": "outdated", "recording_id": MBID}).status_code == 409
    assert c.post(route + "/recording", json={"version": track.youtube_id, "recording_id": MBID}).is_success
    # A different recording with the same title stays separate. A matching id can bridge a spelling change.
    apart = upload(
        c, make_file(tmp_path / "other.flac", title="Song", artist="Singer", musicbrainz_trackid=OTHER)
    )
    assert apart["existing_track"] is None
    newer = make_file(
        tmp_path / "better.flac", title="Alternate spelling", artist="Group", musicbrainz_trackid=MBID
    )
    row = upload(c, newer)
    assert row["existing_track"]["id"] == track.id
    path = f"/api/quality/uploads/{row['id']}"
    choice = dict(source_id=row["source_id"], track_id=track.id, version=track.youtube_id, private=False)
    for wrong in ({"version": "stale"}, {"source_id": "wrong"}, {"track_id": None}):
        assert c.post(path, json={**choice, **wrong}).status_code == 409
    assert c.post(path, json=choice).status_code == 204
    run_worker(c)
    after = track_by_title(c, "Song")
    assert after.id == track.id and after.youtube_id == row["source_id"]
    assert (
        paths.absolute(settings, paths.original_rel_path(after.youtube_id)).read_bytes() == newer.read_bytes()
    )
    assert not paths.absolute(settings, paths.original_rel_path(track.youtube_id)).exists()
    assert c.get("/api/uploads").json() == [apart]
    assert (
        c.post(route + "/recording", json={"version": after.youtube_id, "recording_id": None}).json()[
            "recording_id"
        ]
        is None
    )


def test_cd_import_with_local_drive_stub(
    app: FastAPI,
    settings: Settings,
    admin_client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    toc = "  1.   225 [00:03.00]    0 [00:00.00]  no   no  2"
    disc = cds.parse_toc(toc)
    assert disc and disc.sectors == [225] and len(disc.id) == 28
    assert cds.parse_toc("empty drive") is None
    with pytest.raises(ValueError):
        cds.parse_toc(toc.replace("1.", "2."))
    drive = tmp_path / "dev"
    monkeypatch.setattr(Path, "is_block_device", lambda path: path == drive)
    tool = tmp_path / "cdparanoia"
    tool.write_text(
        '#!/bin/sh\nif [ "$3" = "-Q" ]; then echo "' + toc + '" >&2; exit 0; fi\n'
        '[ "$2" = "-X" ] || exit 1\ncp "$4" "$6"\n'
    )
    tool.chmod(0o700)
    monkeypatch.setenv("PATH", str(tmp_path) + os.pathsep + os.environ["PATH"])
    settings.cd_device = drive
    settings.cd_musicbrainz = True
    medium = {
        "position": 1,
        "discs": [{"id": disc.id}],
        "tracks": [{"title": "From disc", "recording": {"id": MBID}, "artist-credit": [{"name": "Group"}]}],
    }
    fetch = Mock(
        return_value=(200, json.dumps({"releases": [{"title": "Album", "media": [medium]}]}).encode())
    )
    app.state.musicbrainz = MusicBrainz(fetch)
    scan = scanner(app, settings, admin_client)
    for seconds in (1, 3):
        with wave.open(str(drive), "wb") as w:
            w.setparams((2, 2, 44100, 0, "NONE", ""))
            w.writeframes(bytes(seconds * 44100 * 4))
        scan.scan()
        if seconds == 1:
            assert scan.status.disc == "error"
            assert admin_client.get("/api/uploads?automatic=true").json() == []
    assert scan.status.disc == "done"
    run_worker(admin_client)
    track = track_by_title(admin_client, "From disc")
    assert track.recording_id == MBID and track.artist.name == "Group"
    assert track.source_audio and track.source_audio["flac"]
    drive.unlink()
    scan.scan()
    assert scan.status.disc == "done"
    fetch.assert_called_once()


def test_restore_original_of_a_renamed_legacy_upload(
    settings: Settings, admin_client: TestClient, tmp_path: Path
) -> None:
    c = admin_client
    file = make_file(tmp_path / "old.flac", title="Original title", artist="Band")
    upload(c, file)
    start_import(c)
    run_worker(c)
    track = track_by_title(c, "Original title")
    path = f"/api/tracks/{track.id}/stream"
    before = c.get(path).content
    original = paths.absolute(settings, paths.original_rel_path(track.youtube_id))
    original.unlink()
    paths.absolute(settings, paths.flac_rel_path(track.youtube_id)).unlink()
    with db_session(c) as db:
        track.title = "Renamed"
        track.source_audio = None
        db.merge(track)
        db.commit()
    assert c.get(path + ".flac").status_code == 404
    row = upload(c, file)
    assert row["existing_track"]["id"] == track.id
    assert start_import(c)["waiting"] == 1
    assert start_import(c, replace=[row["id"]])["job"]
    run_worker(c)
    assert original.read_bytes() == file.read_bytes()
    assert track_by_title(c, "Renamed").id == track.id
    assert c.get(path).content == before
    assert c.get(path + ".flac").content.startswith(b"fLaC")


def test_unfinished_upgrade_never_publishes_files(
    settings: Settings,
    admin_client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    c = admin_client
    file = make_file(tmp_path / "old.mp3", title="Upgrade", artist="Test")
    upload(c, file)
    start_import(c)
    run_worker(c)
    track = track_by_title(c, "Upgrade")
    stream = f"/api/tracks/{track.id}/stream"
    before = c.get(stream).content
    replacement = make_file(tmp_path / "new.flac", title="Upgrade", artist="Test")
    row = upload(c, replacement)
    job = start_import(c, replace=[row["id"]])["job"]
    incoming = row["source_id"]
    attempted = []

    def interrupted(*args: object, **kwargs: object) -> None:
        attempted.append(c.get(stream).content)
        raise media.MediaError("unreadable")

    with monkeypatch.context() as patch:
        patch.setattr(media, "to_flac", interrupted)
        run_worker(c)
    assert attempted == [before]
    assert c.get(stream).content == before
    for path in (paths.original_rel_path, paths.flac_rel_path, paths.audio_rel_path):
        assert not paths.absolute(settings, path(incoming)).exists()
    assert (
        paths.absolute(settings, paths.original_rel_path(track.youtube_id)).read_bytes() == file.read_bytes()
    )
    assert c.post(f"/api/import/jobs/{job['id']}/retry").is_success
    run_worker(c)
    assert c.get(stream + ".flac").content.startswith(b"fLaC")


def test_opus_payload_bitrate_ignores_large_tags(tmp_path: Path) -> None:
    one = make_file(tmp_path / "small.ogg", "-c:a", "libopus")
    two = make_file(tmp_path / "large.ogg", "-c:a", "libopus", comment="x" * 64000)
    first = media.probe_audio(one).source(one)
    second = media.probe_audio(two).source(two)
    assert first.bitrate_kbps and first.bitrate_kbps == second.bitrate_kbps
    assert second.size_bytes > first.size_bytes + 60000
    assert not first.lossless and not first.flac


@pytest.mark.parametrize(
    ("name", "codec"),
    [("file.wav", "pcm_s24le"), ("file.m4a", "alac"), ("file.flac", "flac"), ("file.wv", "wavpack")],
)
def test_lossless_stream_preserves_samples(
    name: str, codec: str, admin_client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    original = make_file(tmp_path / name, "-c:a", codec, "-ar", "96000", title="Sample check")
    c = admin_client
    upload(c, original)
    start_import(c)
    run_worker(c)
    song = track_by_title(c, "Sample check")
    assert song.source_audio and song.source_audio["flac"]
    lossless = paths.absolute(settings, paths.flac_rel_path(song.youtube_id))

    def samples(file: Path) -> bytes:
        return subprocess.check_output(
            ["ffmpeg", "-v", "error", "-i", str(file), "-map", "0:a:0", "-f", "s32le", "pipe:1"], timeout=30
        )

    assert samples(lossless) == samples(original)


def test_disc_skips_a_damaged_track_and_retries_only_that_track(
    app: FastAPI,
    settings: Settings,
    admin_client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings.cd_device = tmp_path / "device"
    monkeypatch.setattr(Path, "is_block_device", lambda path: path == settings.cd_device)
    disc = cds.Disc("example-disc", [225, 225])
    monkeypatch.setattr(cds, "query", lambda _: disc)
    calls = []

    def read(
        device: Path, folder: Path, number: int, sectors: int, tags: dict[str, str], stop: object
    ) -> Path:
        calls.append(number)
        if len(calls) == 1:
            raise OSError("unreadable")
        return make_file(folder / "test.flac", title=tags["title"], album=tags["album"])

    monkeypatch.setattr(cds, "read_track", read)
    fetch = Mock()
    app.state.musicbrainz = MusicBrainz(fetch)
    scan = scanner(app, settings, admin_client)
    scan.scan()
    assert scan.status.disc == "error" and calls == [1, 2]
    scan.scan()
    assert scan.status.disc == "done" and calls == [1, 2, 1]
    fetch.assert_not_called()
    run_worker(admin_client)
    assert admin_client.get("/api/quality").json()["counts"] == {"lossless": 2, "all": 2}


def test_shared_and_private_track_keep_original_until_last_deletion(
    settings: Settings,
    admin_client: TestClient,
    tmp_path: Path,
    client_factory: Callable[[str, str], TestClient],
) -> None:
    private = client_factory("owner", "user")
    file = make_file(tmp_path / "identical.flac", title="Shared file")
    ids = []
    for c, hidden in ((private, True), (admin_client, False)):
        assert upload(c, file)["existing_track"] is None
        job = c.post("/api/uploads/import", json={"private": hidden}).json()["job"]
        ids.append(job["items"][0]["track_id"])
        run_worker(c)
    audio_id = admin_client.get(f"/api/tracks/{ids[1]}").json()["youtube_id"]
    original = paths.absolute(settings, paths.original_rel_path(audio_id))
    assert admin_client.delete(f"/api/tracks/{ids[1]}").status_code == 204
    assert original.read_bytes() == file.read_bytes()
    assert private.get(f"/api/tracks/{ids[0]}/stream.flac").is_success
    assert private.delete(f"/api/tracks/{ids[0]}").status_code == 204
    assert not original.exists()


def forget_original(client: TestClient, settings: Settings, track: Track) -> None:
    """As if it had been uploaded before originals were kept."""
    for path in (paths.original_rel_path, paths.flac_rel_path):
        paths.absolute(settings, path(track.youtube_id)).unlink()
    with db_session(client) as db:
        db.get_one(Track, track.id).source_audio = None
        db.commit()


def test_failed_restoration_waits_for_another_try(
    settings: Settings, admin_client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    c = admin_client
    file = make_file(tmp_path / "old.flac", title="Legacy", artist="Band")
    upload(c, file)
    start_import(c)
    run_worker(c)
    track = track_by_title(c, "Legacy")
    forget_original(c, settings, track)
    row = upload(c, file)
    job = start_import(c, replace=[row["id"]])["job"]
    with monkeypatch.context() as patch:
        patch.setattr(media, "to_flac", Mock(side_effect=media.MediaError("unreadable")))
        run_worker(c)
    assert c.post("/api/import/archive").status_code == 204
    mine = {entry["id"]: entry for entry in c.get("/api/import/jobs").json()}
    assert mine[job["id"]]["unresolved"] == 1
    assert c.get(f"/api/tracks/{track.id}/stream").is_success
    assert c.post(f"/api/import/jobs/{job['id']}/retry").is_success
    run_worker(c)
    assert c.get(f"/api/import/jobs/{job['id']}").json()["unresolved"] == 0
    assert c.get(f"/api/tracks/{track.id}/stream.flac").content.startswith(b"fLaC")


def test_replaced_audio_forgets_the_old_recording(admin_client: TestClient, tmp_path: Path) -> None:
    c = admin_client
    old = make_file(
        tmp_path / "old.flac",
        title="Song",
        artist="Band",
        musicbrainz_trackid=MBID,
        isrc="USABC2400001",
    )
    upload(c, old)
    start_import(c)
    run_worker(c)
    assert track_by_title(c, "Song").recording_id == MBID
    row = upload(c, make_file(tmp_path / "new.flac", seconds=4, title="Song", artist="Band"))
    start_import(c, replace=[row["id"]])
    run_worker(c)
    track = track_by_title(c, "Song")
    assert track.youtube_id == row["source_id"]
    assert track.recording_id is None and track.isrc is None


def test_shared_legacy_track_learns_from_the_private_copy(
    settings: Settings, admin_client: TestClient, tmp_path: Path
) -> None:
    c = admin_client
    file = make_file(tmp_path / "same.flac", title="Twice", artist="Band", musicbrainz_trackid=MBID)
    upload(c, file)
    start_import(c)
    run_worker(c)
    shared = track_by_title(c, "Twice")
    forget_original(c, settings, shared)
    with db_session(c) as db:
        db.get_one(Track, shared.id).recording_id = None
        db.commit()
    row = upload(c, file)
    body = {"private": True, "keep": [row["id"]]}
    private_id = c.post("/api/uploads/import", json=body).json()["job"]["items"][0]["track_id"]
    run_worker(c)
    assert private_id != shared.id
    result = c.put(f"/api/tracks/{private_id}/visibility", json={"private": False}).json()
    assert result["id"] == shared.id and result["recording_id"] == MBID
    assert result["source_audio"]["lossless"]
    assert c.get(f"/api/tracks/{shared.id}/stream.flac").content.startswith(b"fLaC")


def test_folder_becomes_few_jobs(
    app: FastAPI,
    settings: Settings,
    admin_client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    c = admin_client
    settings.import_folder = tmp_path / "inbox"
    monkeypatch.setattr(scanner_module, "MAX_JOB_SONGS", 3)
    for number in range(1, 5):
        folder = settings.import_folder / f"CD {number % 2}"
        folder.mkdir(parents=True, exist_ok=True)
        song = make_file(
            folder / f"{number}.flac",
            seconds=number,
            title=f"Song {number}",
            artist="Band",
            album="Album",
            track=str(number),
        )
        os.utime(song, (0, 0))
    # The same file twice is one song, also within one job.
    twin = settings.import_folder / "CD 0" / "copy.flac"
    twin.write_bytes((settings.import_folder / "CD 0" / "2.flac").read_bytes())
    os.utime(twin, (0, 0))
    scan = scanner(app, settings, c)
    scan.scan()
    jobs = c.get("/api/import/jobs").json()
    assert len(jobs) == 2 and {job["title"] for job in jobs} == {"Band - Album"}
    assert sum(job["total"] for job in jobs) == 4
    assert scan.status.skipped == 0 and list(paths.tmp_dir(settings).iterdir()) == []
    run_worker(c)
    assert c.get("/api/quality").json()["counts"] == {"lossless": 4, "all": 4}
    scan.scan()
    assert len(c.get("/api/import/jobs").json()) == 2


def test_unreadable_file_is_copied_only_once(
    app: FastAPI,
    settings: Settings,
    admin_client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    c = admin_client
    folder = tmp_path / "inbox"
    folder.mkdir()
    settings.import_folder = folder
    broken = folder / "broken.wav"
    broken.write_bytes(b"no audio" * 100)
    # A name that is no UTF-8 must not keep the others out either.
    odd = Path(os.fsdecode(os.fsencode(folder) + b"/caf\xe9.flac"))
    odd.write_bytes(make_file(tmp_path / "fine.flac", title="Fine", artist="Band").read_bytes())
    for file in (broken, odd):
        os.utime(file, (0, 0))
    probe = Mock(side_effect=media.probe_upload)
    monkeypatch.setattr(media, "probe_upload", probe)
    scan = scanner(app, settings, c)
    scan.scan()
    assert probe.call_count == 2 and "broken.wav" in caplog.text
    # Also after a restart, and the page goes on to say that something is missing.
    scan = scanner(app, settings, c)
    scan.scan()
    assert probe.call_count == 2 and scan.status.skipped == 1
    assert list(paths.tmp_dir(settings).iterdir()) == []
    assert track_by_title(c, "Fine").source_title == "caf\ufffd.flac"
    make_file(broken, title="Repaired", artist="Band")
    os.utime(broken, (1, 1))
    scan.scan()
    assert scan.status.skipped == 0 and track_by_title(c, "Repaired").status == "pending"


def test_wavpack_is_lossless_except_in_hybrid_mode(tmp_path: Path) -> None:
    file = make_file(tmp_path / "rip.wv")
    source = media.probe_audio(file).source(file)
    assert (source.codec, source.lossless, source.flac) == ("wavpack", True, True)
    data = bytearray(file.read_bytes())
    data[24] |= 0x8  # the flag of the hybrid mode in the header of the first block
    file.write_bytes(data)
    source = media.probe_audio(file).source(file)
    assert (source.codec, source.lossless, source.flac) == ("wavpack", False, False)


@pytest.mark.parametrize("codec", ["wmalossless", "dsd_lsbf_planar"])
def test_other_lossless_codecs(codec: str, tmp_path: Path) -> None:
    info = media.AudioInfo(
        codec=codec,
        bitrate_kbps=900,
        duration_s=3,
        size_bytes=1,
        sample_rate=44100,
        bit_depth=16,
        channels=2,
    )
    source = info.source(tmp_path)
    # FLAC has no DSD, it would have to be converted.
    assert source.lossless and source.flac == (codec == "wmalossless")


def test_recording_search_goes_on_without_the_isrc() -> None:
    hits = json.dumps({"recordings": [{"id": MBID, "title": "Song"}]}).encode()
    fetch = Mock(side_effect=[(200, b'{"recordings": []}'), (200, hits)])
    assert [str(hit.id) for hit in MusicBrainz(fetch).search("Song", "Band", 3, "USABC2400001")] == [MBID]
    queries = [parse_qs(urlsplit(call.args[1]).query)["query"][0] for call in fetch.call_args_list]
    assert queries == ["isrc:USABC2400001", 'recording:"Song" AND artist:"Band"']
