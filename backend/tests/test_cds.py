"""What the server knows about a CD that the desktop app reads, without the network."""

import json
from pathlib import Path
from typing import Any
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from homejam import musicbrainz
from homejam.musicbrainz import MusicBrainz
from tests.test_uploads import make_file, run_worker, start_import, track_by_title, upload

DISC = "I5l9cCSFccLKFEKS.7wqSZAorPU-"
MBID = "23af2cee-0c55-4654-bc11-000000000001"
RELEASE = "8e061dc4-790e-4587-ba53-011e7852f88d"


def release(title: str, *, front: bool, date: str = "", tracks: int = 1) -> dict[str, Any]:
    credit = [{"name": "Group", "joinphrase": " & "}, {"name": "Guest"}]
    songs = [
        {"title": f"Song {n}", "recording": {"id": MBID}, "artist-credit": credit} for n in range(tracks)
    ]
    return {
        "id": RELEASE,
        "title": title,
        "date": date,
        "artist-credit": [{"name": "Group"}],
        "cover-art-archive": {"front": front},
        "media": [
            {"position": 1, "discs": [{"id": "another"}], "tracks": songs},
            {"position": 2, "discs": [{"id": DISC}], "tracks": songs},
        ],
    }


def test_editions_of_a_disc(app: FastAPI, admin_client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(musicbrainz.time, "sleep", lambda _: None)
    releases = [
        release("Plain", front=False, date="1990"),
        release("Reissue", front=True, date="2001-02-03"),
        release("First", front=True, date="1991"),
        release("Longer", front=True, tracks=2),
    ]
    fetch = Mock(side_effect=[(503, b"busy"), (200, json.dumps({"releases": releases}).encode())])
    app.state.musicbrainz = MusicBrainz(fetch)
    found = admin_client.get(f"/api/cds/{DISC}?tracks=1").json()
    assert [entry["title"] for entry in found] == ["First", "Reissue", "Plain"]
    assert found[0]["artist"] == "Group" and found[0]["disc"] == 2 and found[0]["country"] is None
    assert found[0]["tracks"] == [{"title": "Song 0", "artist": "Group & Guest", "recording_id": MBID}]
    url = urlsplit(fetch.call_args.args[1])
    assert url.path == f"/ws/2/discid/{DISC}"
    # With "discids" MusicBrainz refuses the request, the discs are there anyway.
    assert parse_qs(url.query)["inc"] == ["recordings artist-credits"]


def test_unknown_disc_and_missing_musicbrainz(
    app: FastAPI, admin_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(musicbrainz.time, "sleep", lambda _: None)
    app.state.musicbrainz = MusicBrainz(Mock(return_value=(404, b"{}")))
    assert admin_client.get(f"/api/cds/{DISC}?tracks=1").json() == []
    fetch = Mock(return_value=(503, b"busy"))
    app.state.musicbrainz = MusicBrainz(fetch)
    answer = admin_client.get(f"/api/cds/{DISC}?tracks=1")
    assert answer.status_code == 503 and answer.json()["error"]["code"] == "musicbrainz_unavailable"
    assert fetch.call_count == 3
    assert admin_client.get("/api/cds/not-a-disc?tracks=1").status_code == 422


def test_cover_of_a_release(app: FastAPI, admin_client: TestClient, client: TestClient) -> None:
    load = Mock(return_value=b"\xff\xd8\xffpicture")
    app.state.musicbrainz = MusicBrainz(Mock(), load)
    answer = admin_client.get(f"/api/cds/covers/{RELEASE}")
    assert answer.content == b"\xff\xd8\xffpicture" and answer.headers["content-type"] == "image/jpeg"
    load.assert_called_once_with(f"https://coverartarchive.org/release/{RELEASE}/front-1200")
    for result in ({"return_value": b"<html>"}, {"side_effect": OSError("missing")}):
        app.state.musicbrainz = MusicBrainz(Mock(), Mock(**result))
        assert admin_client.get(f"/api/cds/covers/{RELEASE}").status_code == 502


@pytest.mark.parametrize(
    ("url", "allowed"),
    [
        ("https://archive.org/download/a.jpg", True),
        ("https://dn711103.ca.archive.org/0/a.jpg", True),
        ("https://coverartarchive.org/release/a", True),
        ("http://archive.org/a.jpg", False),
        ("https://notarchive.org/a.jpg", False),
        ("https://archive.org.example.com/a.jpg", False),
        ("https://archive.org@192.168.0.1/a.jpg", False),
    ],
)
def test_covers_come_only_from_the_archive(url: str, allowed: bool) -> None:
    assert musicbrainz._is_picture_url(url) is allowed


def test_songs_are_compared_and_imported_one_by_one(admin_client: TestClient, tmp_path: Path) -> None:
    c = admin_client
    upload(c, make_file(tmp_path / "old.mp3", title="Known", artist="Group"))
    start_import(c)
    run_worker(c)
    known = track_by_title(c, "Known")
    duration = known.duration_s
    songs = [
        {"title": "known", "artist": "Group", "duration_s": duration},
        {"title": "New", "artist": "Group", "duration_s": duration, "recording_id": MBID},
    ]
    found = c.post("/api/cds/compare", json={"songs": songs}).json()
    assert found[0]["id"] == known.id and found[0]["source_audio"]["lossless"] is False
    assert found[1] is None

    waiting = upload(c, make_file(tmp_path / "waiting.flac", title="Waiting", artist="Somebody"))
    row = upload(c, make_file(tmp_path / "cd.flac", title="Known", artist="Group"))
    result = start_import(c, only=[row["id"]], replace=[row["id"]])
    assert result["job"] and result["waiting"] == 0
    # Files that wait for a decision of the user are not touched.
    assert [entry["id"] for entry in c.get("/api/uploads").json()] == [waiting["id"]]
    run_worker(c)
    after = track_by_title(c, "Known")
    assert after.id == known.id and after.source_audio and after.source_audio["lossless"]
