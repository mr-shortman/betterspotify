"""Cut tracks: on import, later, taken back, and the files they share."""

import asyncio
import hashlib
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from betterspotify import media
from betterspotify.config import Settings
from betterspotify.cuts import Cut, checked_cut, cut_id
from betterspotify.errors import AppError
from betterspotify.models import SpotifyTrackMatch, Track, User, utcnow
from betterspotify.visibility import existing_track_ids, usable_tracks
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session

VIDEO_ID = "cutvideo001"
VIDEO_URL = f"https://www.youtube.com/watch?v={VIDEO_ID}"


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def audio(settings: Settings, youtube_id: str) -> Path:
    return settings.data_dir / "audio" / youtube_id[:2] / f"{youtube_id}.m4a"


def covers(settings: Settings, youtube_id: str) -> list[bool]:
    return [(settings.data_dir / "covers" / f"{youtube_id}_{size}.jpg").is_file() for size in (600, 120)]


def library_track(client: TestClient, settings: Settings) -> int:
    with db_session(client) as db:
        return create_track(db, settings, VIDEO_ID).id


def import_cut(client: TestClient, start_ms: int, end_ms: int | None) -> dict[str, Any]:
    response = client.post(
        "/api/import",
        json={"url": VIDEO_URL, "mode": "video", "cut": {"start_ms": start_ms, "end_ms": end_ms}},
    )
    assert response.status_code == 201, response.text
    asyncio.run(app_for(client).state.worker.run_until_idle())
    track_id = response.json()["items"][0]["track_id"]
    return cast(dict[str, Any], client.get(f"/api/tracks/{track_id}").json())


def use_video(client: TestClient) -> FakeDownloader:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID, duration_s=3)
    app_for(client).state.downloader = fake
    return fake


def test_checked_cut() -> None:
    assert checked_cut(None, 60_000) is None
    assert checked_cut(Cut(), 60_000) is None
    assert checked_cut(Cut(end_ms=60_000), 60_000) is None
    assert checked_cut(Cut(start_ms=500, end_ms=70_000), 60_000) == Cut(start_ms=500)
    assert checked_cut(Cut(start_ms=1000, end_ms=9000), None) == Cut(start_ms=1000, end_ms=9000)
    for cut in (Cut(start_ms=5000, end_ms=5500), Cut(start_ms=9000, end_ms=2000), Cut(start_ms=59_500)):
        with pytest.raises(AppError) as error:
            checked_cut(cut, 60_000)
        assert error.value.code == "invalid_cut"


def test_cut_id_looks_like_a_youtube_id_and_depends_on_the_times() -> None:
    ids = {cut_id(VIDEO_ID, cut) for cut in (None, Cut(start_ms=1000), Cut(end_ms=1000), Cut(start_ms=1001))}
    assert len(ids) == 4
    assert VIDEO_ID in ids
    assert all(len(value) == 11 for value in ids)


def test_cut_audio_takes_the_part_between_the_times(tmp_path: Path) -> None:
    source, part = tmp_path / "source.m4a", tmp_path / "part.m4a"
    # Two seconds of silence, two of a tone, two of silence.
    gate = "volume='between(t,2,4)':eval=frame"
    media.run_ffmpeg(["-f", "lavfi", "-i", "sine=duration=6", "-af", gate, "-c:a", "aac", str(source)])
    media.cut_audio(source, part, 2000, 4000)
    assert abs(media.duration_ms(part) - 2000) <= 50
    assert media.probe_audio(part).codec == "aac"
    found = media.run_ffmpeg(["-i", str(part), "-af", "silencedetect=n=-40dB:d=0.08", "-f", "null", "-"])
    assert "silence_start" not in found.stderr
    with pytest.raises(media.MediaError):
        media.cut_audio(source, tmp_path / "none.m4a", 60_000, 70_000)
    assert sorted(path.name for path in tmp_path.iterdir()) == ["part.m4a", "source.m4a"]


def test_import_with_times(admin_client: TestClient, settings: Settings) -> None:
    fake = use_video(admin_client)
    track = import_cut(admin_client, 500, 2000)
    assert track["status"] == "ready"
    assert track["duration_s"] == 2  # 1.5 seconds
    assert track["cut"] == {"source_id": VIDEO_ID, "start_ms": 500, "end_ms": 2000}
    assert track["youtube_id"] == cut_id(VIDEO_ID, Cut(start_ms=500, end_ms=2000))
    assert ("download", VIDEO_ID) in fake.calls
    assert audio(settings, track["youtube_id"]).is_file()
    assert covers(settings, track["youtube_id"]) == [True, True]

    # Another part of the same video is another track, the same part is not.
    second = import_cut(admin_client, 1500, None)
    assert second["id"] != track["id"]
    assert import_cut(admin_client, 500, 2000)["id"] == track["id"]
    whole = import_cut(admin_client, 0, None)
    assert whole["youtube_id"] == VIDEO_ID
    assert whole["cut"] is None


def test_import_refuses_impossible_times(admin_client: TestClient) -> None:
    use_video(admin_client)
    body = {"url": VIDEO_URL, "mode": "video", "cut": {"start_ms": 2500, "end_ms": None}}
    response = admin_client.post("/api/import", json=body)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_cut"
    assert admin_client.get("/api/tracks").json()["items"] == []


def test_cut_change_and_take_back(admin_client: TestClient, settings: Settings) -> None:
    track_id = library_track(admin_client, settings)
    original = hashlib.sha256(audio(settings, VIDEO_ID).read_bytes()).digest()
    with db_session(admin_client) as db:
        db.add(SpotifyTrackMatch(spotify_track_id="spotify1", youtube_id=VIDEO_ID, updated_at=utcnow()))
        db.commit()

    first = admin_client.put(f"/api/tracks/{track_id}/cut", json={"start_ms": 1000}).json()
    assert first["cut"] == {"source_id": VIDEO_ID, "start_ms": 1000, "end_ms": None}
    assert first["duration_s"] == 2
    assert first["has_cover"] is True
    assert covers(settings, first["youtube_id"]) == [True, True]
    assert covers(settings, VIDEO_ID) == [False, False]
    with db_session(admin_client) as db:
        match = db.get(SpotifyTrackMatch, "spotify1")
        assert match is not None and match.youtube_id == first["youtube_id"]

    second = admin_client.put(f"/api/tracks/{track_id}/cut", json={"start_ms": 0, "end_ms": 1500}).json()
    assert second["youtube_id"] != first["youtube_id"]
    assert not audio(settings, first["youtube_id"]).exists()
    assert audio(settings, VIDEO_ID).is_file()

    # The whole audio can still be heard, to choose other times.
    whole = admin_client.get(f"/api/tracks/{track_id}/stream?v={VIDEO_ID}").content
    assert hashlib.sha256(whole).digest() == original
    part = admin_client.get(f"/api/tracks/{track_id}/stream?v={second['youtube_id']}").content
    assert part == audio(settings, second["youtube_id"]).read_bytes()

    back = admin_client.put(f"/api/tracks/{track_id}/cut", json={"start_ms": 0, "end_ms": None}).json()
    assert back["youtube_id"] == VIDEO_ID
    assert back["cut"] is None
    assert back["duration_s"] == 3
    assert covers(settings, VIDEO_ID) == [True, True]
    assert hashlib.sha256(audio(settings, VIDEO_ID).read_bytes()).digest() == original
    assert len(list(settings.audio_dir.rglob("*.m4a"))) == 1


def test_cut_errors(admin_client: TestClient, settings: Settings) -> None:
    track_id = library_track(admin_client, settings)
    url = f"/api/tracks/{track_id}/cut"
    assert admin_client.put("/api/tracks/999/cut", json={"start_ms": 1}).status_code == 404
    assert admin_client.put(url, json={"start_ms": -1}).status_code == 422
    assert admin_client.put(url, json={"start_ms": 2900}).json()["error"]["code"] == "invalid_cut"
    with db_session(admin_client) as db:
        db.get_one(Track, track_id).status = "processing"
        db.commit()
    busy = admin_client.put(url, json={"start_ms": 1000})
    assert (busy.status_code, busy.json()["error"]["code"]) == (409, "track_busy")


def test_two_cuts_share_the_whole_audio_until_both_are_gone(
    admin_client: TestClient, settings: Settings
) -> None:
    use_video(admin_client)
    first = import_cut(admin_client, 0, 1500)
    second = import_cut(admin_client, 1500, None)
    whole = import_cut(admin_client, 0, None)
    same = admin_client.put(f"/api/tracks/{first['id']}/cut", json={"start_ms": 0, "end_ms": None})
    assert (same.status_code, same.json()["error"]["code"]) == (409, "source_in_use")

    admin_client.delete(f"/api/tracks/{whole['id']}")
    assert audio(settings, VIDEO_ID).is_file()
    admin_client.delete(f"/api/tracks/{first['id']}")
    assert audio(settings, VIDEO_ID).is_file()
    assert audio(settings, second["youtube_id"]).is_file()
    admin_client.delete(f"/api/tracks/{second['id']}")
    assert list(settings.audio_dir.rglob("*.m4a")) == []


def test_another_source_ends_the_cut(admin_client: TestClient, settings: Settings) -> None:
    fake = use_video(admin_client)
    track = import_cut(admin_client, 500, 2000)
    fake.videos["othervideo1"] = fake_video("othervideo1")
    url = f"/api/tracks/{track['id']}/source"
    same = admin_client.post(url, json={"url": VIDEO_URL})
    assert same.json()["error"]["code"] == "same_source"
    replaced = admin_client.post(url, json={"url": "https://youtu.be/othervideo1"}).json()
    assert (replaced["youtube_id"], replaced["cut"]) == ("othervideo1", None)
    assert list(settings.audio_dir.rglob("*.m4a")) == []


def test_a_cut_song_counts_as_imported(admin_client: TestClient, settings: Settings) -> None:
    fake = use_video(admin_client)
    fake.video_searches["fake song"] = [fake_video(VIDEO_ID), fake_video("othervideo1")]
    track = import_cut(admin_client, 500, 2000)
    found = admin_client.get("/api/youtube/search?q=%20fake%20%20song").json()
    assert [video["existing_track_id"] for video in found] == [track["id"], None]
    assert found[0]["channel"] == "FakeArtistVEVO"
    # The link preview offers the video again, for another part of it.
    preview = admin_client.post("/api/import/preview", json={"url": VIDEO_URL}).json()
    assert preview["video"]["existing_track_id"] is None
    with db_session(admin_client) as db:
        assert len(db.scalars(select(Track)).all()) == 1


def test_private_cuts_share_files_but_not_each_other(
    admin_client: TestClient, client_factory: Callable[[str], TestClient], settings: Settings
) -> None:
    use_video(admin_client)
    alice = client_factory("alice")
    shared = import_cut(admin_client, 0, None)
    cut = {"start_ms": 500, "end_ms": 2000}

    def private_cut(times: dict[str, int]) -> dict[str, Any]:
        body = {"url": VIDEO_URL, "mode": "video", "private": True, "cut": times}
        job = alice.post("/api/import", json=body).json()
        asyncio.run(app_for(admin_client).state.worker.run_until_idle())
        return cast(dict[str, Any], alice.get(f"/api/tracks/{job['items'][0]['track_id']}").json())

    mine = private_cut(cut)
    assert (mine["private"], mine["status"], mine["cut"]["start_ms"]) == (True, "ready", 500)
    for path in ("", "/playlists", f"/stream?v={VIDEO_ID}"):
        assert admin_client.get(f"/api/tracks/{mine['id']}{path}").status_code == 404
    assert admin_client.put(f"/api/tracks/{mine['id']}/cut", json=cut).status_code == 404

    # The same cut of the shared track is no conflict: nobody hears that somebody else has it.
    same = admin_client.put(f"/api/tracks/{shared['id']}/cut", json=cut)
    assert same.status_code == 200
    assert same.json()["youtube_id"] == mine["youtube_id"]
    assert same.json()["has_cover"] is True
    assert admin_client.get(f"/api/covers/{mine['youtube_id']}?size=120").status_code == 200

    # Files stay as long as one of the two needs them.
    assert admin_client.delete(f"/api/tracks/{shared['id']}").status_code == 204
    assert alice.get(f"/api/tracks/{mine['id']}/stream").status_code == 200
    back = alice.put(f"/api/tracks/{mine['id']}/cut", json={"start_ms": 0, "end_ms": None})
    assert (back.status_code, back.json()["youtube_id"]) == (200, VIDEO_ID)
    assert alice.delete(f"/api/tracks/{mine['id']}").status_code == 204
    assert list(settings.audio_dir.rglob("*.m4a")) == []


def test_only_a_ready_cut_counts_for_a_playlist_import(admin_client: TestClient, settings: Settings) -> None:
    """A failed one would be taken for a track that gets the whole video as its new source."""
    use_video(admin_client)
    track = import_cut(admin_client, 500, 2000)
    with db_session(admin_client) as db:
        user_id = db.scalar(select(User.id))
        assert user_id is not None
        assert usable_tracks(db, user_id, [VIDEO_ID], False)[VIDEO_ID].id == track["id"]
        assert usable_tracks(db, user_id, [VIDEO_ID], False, cuts=False) == {}
        db.get_one(Track, track["id"]).status = "failed"
        db.commit()
        assert usable_tracks(db, user_id, [VIDEO_ID], False) == {}
        assert existing_track_ids(db, user_id, [VIDEO_ID]) == {VIDEO_ID: track["id"]}
