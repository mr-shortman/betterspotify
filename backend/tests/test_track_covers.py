"""Choosing, uploading and removing the covers of tracks."""

import asyncio
from pathlib import Path
from typing import Any, cast

import pytest
from alembic import command
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text

from homejam import paths
from homejam.config import Settings
from homejam.db import make_engine
from homejam.events import Event
from homejam.migrate import alembic_config
from homejam.models import Track
from homejam.ytmusic import YtmRelease, YtmTrack, YtMusicError
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session
from tests.media_helpers import image_size, make_image

FIRST, SECOND, SINGLE = "coverfirst1", "coversecnd2", "coversingl3"
PICTURE_URL = "https://lh3.googleusercontent.com/abc=w226-h226-l90-rj"


class FakeMusic:
    def __init__(self) -> None:
        self.error: YtMusicError | None = None
        self.albums: dict[str, tuple[YtmRelease, ...]] = {}
        self.songs: tuple[YtmTrack, ...] = ()

    def search_albums(self, query: str) -> tuple[YtmRelease, ...]:
        if self.error is not None:
            raise self.error
        return self.albums.get(query, ())

    def search_songs(self, query: str) -> tuple[YtmTrack, ...]:
        return self.songs


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def add(client: TestClient, settings: Settings, youtube_id: str, **values: Any) -> int:
    with db_session(client) as db:
        return create_track(db, settings, youtube_id, **{"album": "Album", **values}).id


def files(settings: Settings, cover_id: str) -> bool:
    found = {paths.absolute(settings, paths.cover_rel_path(cover_id, size)).is_file() for size in (600, 120)}
    assert len(found) == 1, "both sizes or none"
    return found.pop()


def picture(tmp_path: Path, width: int = 700, height: int = 500) -> bytes:
    return make_image(tmp_path / f"{width}x{height}.png", width, height).read_bytes()


def upload(client: TestClient, track_id: int, data: bytes, query: str = "") -> Any:
    return client.post(f"/api/tracks/{track_id}/cover{query}", files={"file": ("a.png", data, "image/png")})


def choose(client: TestClient, track_id: int, **body: Any) -> Any:
    return client.put(f"/api/tracks/{track_id}/cover", json=body)


def cover_of(client: TestClient, track_id: int) -> str | None:
    return cast(str | None, client.get(f"/api/tracks/{track_id}").json()["cover_id"])


def test_upload_shows_the_picture_and_keeps_the_original(
    admin_client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    track_id = add(admin_client, settings, FIRST)
    assert cover_of(admin_client, track_id) == FIRST

    response = upload(admin_client, track_id, picture(tmp_path))
    assert response.status_code == 200
    body = response.json()
    uploaded = body["cover_id"]
    assert len(uploaded) == 11 and uploaded != FIRST
    assert (body["has_cover"], body["cover_color"] is not None) == (True, True)
    assert image_size(paths.absolute(settings, paths.cover_rel_path(uploaded, 120))) == (120, 120)
    assert list(paths.tmp_dir(settings).iterdir()) == []

    new = admin_client.get(f"/api/covers/{uploaded}")
    assert new.headers["cache-control"] == "private, max-age=86400"
    # Older apps ask with the id of the audio, and may not keep the answer.
    old = admin_client.get(f"/api/covers/{FIRST}")
    assert (old.content, old.headers["cache-control"]) == (new.content, "private, no-cache")
    original = admin_client.get(f"/api/covers/{FIRST}?original=true")
    assert original.status_code == 200 and original.content != new.content

    choices = admin_client.get(f"/api/tracks/{track_id}/covers").json()
    assert [(choice["cover_id"], choice["kind"]) for choice in choices] == [
        (FIRST, "original"),
        (uploaded, "current"),
    ]

    # Back to the original: nobody needs the uploaded one any more.
    assert choose(admin_client, track_id, cover_id=FIRST).json()["cover_id"] == FIRST
    assert (files(settings, uploaded), files(settings, FIRST)) == (False, True)


def test_remove(admin_client: TestClient, settings: Settings) -> None:
    track_id = add(admin_client, settings, FIRST)
    body = choose(admin_client, track_id, cover_id=None).json()
    assert (body["cover_id"], body["has_cover"], body["cover_color"]) == (None, False, None)
    assert admin_client.get(f"/api/covers/{FIRST}").status_code == 404
    assert [c["cover_id"] for c in admin_client.get(f"/api/tracks/{track_id}/covers").json()] == [FIRST]
    album_id = body["album"]["id"]
    assert admin_client.get(f"/api/albums/{album_id}").json()["cover_youtube_id"] is None
    assert choose(admin_client, track_id, cover_id=FIRST).json()["has_cover"] is True


def test_cover_of_another_song_of_the_album(admin_client: TestClient, settings: Settings) -> None:
    single = add(admin_client, settings, SINGLE, title="Single")
    other = add(admin_client, settings, FIRST, title="Other")
    add(admin_client, settings, SECOND, title="Elsewhere", album="Another album")
    choices = admin_client.get(f"/api/tracks/{single}/covers").json()
    assert choices == [
        {"cover_id": SINGLE, "kind": "original", "title": "Single"},
        {"cover_id": FIRST, "kind": "album", "title": "Other"},
    ]
    assert choose(admin_client, single, cover_id=FIRST).json()["cover_id"] == FIRST
    # The picture stays as long as a track shows it, also without the track it came with.
    assert admin_client.delete(f"/api/tracks/{other}").status_code == 204
    assert files(settings, FIRST)
    assert admin_client.get(f"/api/covers/{FIRST}").status_code == 200
    assert admin_client.delete(f"/api/tracks/{single}").status_code == 204
    assert (files(settings, FIRST), files(settings, SINGLE)) == (False, False)


def test_whole_album(
    admin_client: TestClient, settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = [add(admin_client, settings, youtube_id) for youtube_id in (FIRST, SECOND)]
    elsewhere = add(admin_client, settings, SINGLE, album="Another album")
    events: list[Event] = []
    monkeypatch.setattr(app_for(admin_client).state.events, "publish", events.append)
    uploaded = upload(admin_client, ids[0], picture(tmp_path), "?whole_album=true").json()["cover_id"]
    assert [cover_of(admin_client, id) for id in (*ids, elsewhere)] == [uploaded, uploaded, SINGLE]
    assert [(event.data["id"], event.data["cover_id"]) for event in events] == [(id, uploaded) for id in ids]
    assert events[0].data["cover_color"] is not None
    # Nothing changes, nobody hears of it.
    events.clear()
    assert choose(admin_client, ids[1], cover_id=uploaded, whole_album=True).status_code == 200
    assert events == []
    # As long as one of them shows it, it stays.
    choose(admin_client, ids[0], cover_id=FIRST)
    assert files(settings, uploaded)
    choose(admin_client, ids[1], cover_id=None)
    assert not files(settings, uploaded)


def test_refuses_what_is_no_picture(admin_client: TestClient, settings: Settings) -> None:
    track_id = add(admin_client, settings, FIRST)
    for data, status, code in (
        (b"no picture", 400, "invalid_image"),
        (b"\xff\xd8\xff broken", 400, "invalid_image"),
        (b"\xff\xd8\xff" + bytes(5 * 1024 * 1024), 413, "too_large"),
    ):
        response = upload(admin_client, track_id, data)
        assert (response.status_code, response.json()["error"]["code"]) == (status, code)
    assert cover_of(admin_client, track_id) == FIRST
    assert choose(admin_client, track_id, cover_id="unknown0000").status_code == 404
    assert choose(admin_client, track_id, cover_id="../../x").status_code == 422
    assert choose(admin_client, track_id, cover_id=FIRST, url=PICTURE_URL).status_code == 422


def test_private_covers_stay_private(
    admin_client: TestClient, client_factory: Any, settings: Settings, tmp_path: Path
) -> None:
    alice = client_factory("alice")
    alice_id = alice.get("/api/auth/me").json()["id"]
    mine = add(admin_client, settings, FIRST, private_to=alice_id, added_by=alice_id)
    shared = add(admin_client, settings, SECOND)
    uploaded = upload(alice, mine, picture(tmp_path)).json()["cover_id"]
    assert alice.get(f"/api/covers/{uploaded}").headers["cache-control"] == "private, no-store"
    for cover_id in (uploaded, FIRST):
        assert admin_client.get(f"/api/covers/{cover_id}").status_code == 404
        assert admin_client.get(f"/api/covers/{cover_id}?original=true").status_code == 404
        assert choose(admin_client, shared, cover_id=cover_id).status_code == 404
    assert len(admin_client.get(f"/api/tracks/{shared}/covers").json()) == 1
    assert upload(admin_client, mine, picture(tmp_path)).status_code == 404
    # The album of the others is not hers alone, but she sees all of it.
    choose(admin_client, shared, cover_id=None, whole_album=True)
    assert cover_of(alice, mine) == uploaded


def test_youtube_music(admin_client: TestClient, settings: Settings, tmp_path: Path) -> None:
    track_id = add(admin_client, settings, FIRST, title="Song (feat. Guest)")
    music = FakeMusic()
    app_for(admin_client).state.ytmusic = music

    def release(title: str, kind: Any, picture: str, artist: str = "Artist") -> YtmRelease:
        return YtmRelease(
            "MPREb_1",
            None,
            title,
            (artist,),
            kind,
            2020,
            f"https://lh3.googleusercontent.com/{picture}=w226-h226",
        )

    music.albums = {
        "Artist Album": (release("Album", "album", "a"), release("Other", "album", "b")),
        "Artist - Song": (
            release("Song", "single", "c"),
            release("Song", "single", "d", artist="Somebody"),
            release("Song", "album", "e"),
        ),
    }
    music.songs = (
        YtmTrack(
            "x" * 11, "Song", ("Artist",), "Album", 3, "https://lh3.googleusercontent.com/a=w120-h120-l90-rj"
        ),
        YtmTrack(
            "y" * 11, "Song", ("Artist",), "Best of", 3, "https://lh3.googleusercontent.com/f=w120-h120"
        ),
        YtmTrack("z" * 11, "Song", ("Artist",), "Evil", 3, "https://example.test/g=w120-h120"),
    )
    found = admin_client.get(f"/api/tracks/{track_id}/covers/search").json()
    assert [(item["title"], item["kind"], item["url"][34:35]) for item in found] == [
        ("Album", "album", "a"),
        ("Song", "single", "c"),
        ("Best of", "song", "f"),
    ]

    asked: list[str] = []

    def fetch(_method: str, url: str, _headers: dict[str, str], _body: bytes | None) -> tuple[int, bytes]:
        asked.append(url)
        return 200, picture(tmp_path)

    app_for(admin_client).state.fetch_picture = fetch
    chosen = choose(admin_client, track_id, url=PICTURE_URL).json()["cover_id"]
    assert files(settings, chosen)
    assert asked == ["https://lh3.googleusercontent.com/abc=w600-h600-l90-rj"]

    app_for(admin_client).state.fetch_picture = lambda *_: (404, b"")
    response = choose(admin_client, track_id, url=PICTURE_URL)
    assert (response.status_code, response.json()["error"]["code"]) == (502, "cover_download_failed")
    music.error = YtMusicError("ytmusic_rate_limited", "later")
    assert admin_client.get(f"/api/tracks/{track_id}/covers/search").status_code == 503


@pytest.mark.parametrize(
    "url",
    [
        "http://lh3.googleusercontent.com/a",
        "https://googleusercontent.com.example.test/a",
        "https://evilgoogleusercontent.com/a",
        "https://lh3.googleusercontent.com:8080/a",
        "https://user@lh3.googleusercontent.com/a",
        "https://127.0.0.1/a",
        "https://example.test/?https://lh3.googleusercontent.com/a",
        "file:///etc/passwd",
        "https://lh3.googleusercontent.com:x/a",
    ],
)
def test_loads_pictures_only_from_youtube_music(
    admin_client: TestClient, settings: Settings, url: str
) -> None:
    track_id = add(admin_client, settings, FIRST, with_file=False)

    def fetch(*_: Any) -> tuple[int, bytes]:
        raise AssertionError("asked")

    app_for(admin_client).state.fetch_picture = fetch
    assert choose(admin_client, track_id, url=url).status_code == 400


def test_a_chosen_cover_survives_a_cut(admin_client: TestClient, settings: Settings, tmp_path: Path) -> None:
    track_id = add(admin_client, settings, FIRST)
    uploaded = upload(admin_client, track_id, picture(tmp_path)).json()["cover_id"]
    cut = admin_client.put(f"/api/tracks/{track_id}/cut", json={"start_ms": 1000}).json()
    assert cut["cover_id"] == uploaded
    choices = admin_client.get(f"/api/tracks/{track_id}/covers").json()
    assert [choice["cover_id"] for choice in choices] == [FIRST, uploaded]
    with db_session(admin_client) as db:
        track = db.get(Track, track_id)
        assert track is not None and track.source_id == FIRST


def test_a_new_source_replaces_only_its_own_cover(
    admin_client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    fake = FakeDownloader()
    fake.videos = {"newsource01": fake_video("newsource01"), "newsource02": fake_video("newsource02")}
    app = app_for(admin_client)
    app.state.downloader = fake
    plain = add(admin_client, settings, FIRST)
    chosen = add(admin_client, settings, SECOND)
    uploaded = upload(admin_client, chosen, picture(tmp_path)).json()["cover_id"]
    for track_id, video_id in ((plain, "newsource01"), (chosen, "newsource02")):
        body = {"url": f"https://www.youtube.com/watch?v={video_id}"}
        assert admin_client.post(f"/api/tracks/{track_id}/source", json=body).status_code == 200
    assert [cover_of(admin_client, track_id) for track_id in (plain, chosen)] == [None, uploaded]
    assert [files(settings, cover_id) for cover_id in (FIRST, SECOND, uploaded)] == [False, False, True]
    asyncio.run(app.state.worker.run_until_idle())
    assert [cover_of(admin_client, track_id) for track_id in (plain, chosen)] == ["newsource01", uploaded]


def test_migration_and_back(tmp_path: Path) -> None:
    config = alembic_config(engine := make_engine(tmp_path / "app.db"))
    command.upgrade(config, "0022")
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO artists (id, name, name_normalized) VALUES (1, 'A', 'a')"))
        for youtube_id, has_cover in (("with", 1), ("without", 0)):
            connection.execute(
                text(
                    "INSERT INTO tracks (youtube_id, title, artist_id, status, source_title, source_channel, "
                    "added_at, has_cover) VALUES (:id, 'T', 1, 'ready', 'T', 'C', '2026-01-01', :has)"
                ),
                {"id": youtube_id, "has": has_cover},
            )
    command.upgrade(config, "0023")
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT youtube_id, cover_id FROM tracks ORDER BY id")).all()
    assert [tuple(row) for row in rows] == [("with", "with"), ("without", None)]
    command.downgrade(config, "0022")
    with engine.connect() as connection:
        assert connection.execute(text("SELECT has_cover FROM tracks ORDER BY id")).scalars().all() == [1, 0]
