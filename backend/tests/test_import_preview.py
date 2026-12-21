"""Import preview endpoint tests (task 010, SPEC §3.1, §3.2, appendix B "Import")."""

from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from betterspotify.catalog import get_or_create_artist
from betterspotify.downloader import DownloadError, PlaylistEntry, PlaylistInfo
from betterspotify.importer import PLAYLIST_LIMIT, PreviewCache, get_playlist_info
from betterspotify.models import Track, utcnow
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import db_session

VIDEO_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
PLAYLIST_ID = "PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG"
WATCH_WITH_LIST_URL = f"https://www.youtube.com/watch?v=dQw4w9WgXcQ&list={PLAYLIST_ID}"


def app_for(client: TestClient) -> FastAPI:
    """The client fixture's app is a FastAPI instance; starlette types TestClient.app as an ASGI callable."""
    return cast(FastAPI, client.app)


def add_track(db: Session, youtube_id: str, status: str = "ready") -> int:
    artist = get_or_create_artist(db, "Existing Artist")
    track = Track(
        youtube_id=youtube_id,
        title="Existing",
        artist=artist,
        status=status,
        source_title="Existing",
        source_channel="Existing Artist",
        added_at=utcnow(),
    )
    db.add(track)
    db.commit()
    return track.id


class _LimitRecordingFake(FakeDownloader):
    def __init__(self) -> None:
        super().__init__()
        self.limits: list[int] = []

    def playlist_info(self, playlist_id: str, limit: int = 500) -> PlaylistInfo:
        self.limits.append(limit)
        return super().playlist_info(playlist_id, limit=limit)


def test_video_preview_returns_metadata_and_no_existing_track(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos["dQw4w9WgXcQ"] = fake_video("dQw4w9WgXcQ")
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import/preview", json={"url": VIDEO_URL})

    assert response.status_code == 200
    body = response.json()
    assert body["kind"] == "video"
    video = body["video"]
    assert video["youtube_id"] == "dQw4w9WgXcQ"
    assert video["title"] == "Fake Song"
    assert video["artist"] == "Fake Artist"
    assert video["album"] is None
    assert video["year"] is None
    assert video["duration_s"] == 3
    assert video["thumbnail_url"] is None
    assert video["source_title"] == "Fake Artist - Fake Song (Official Video)"
    assert video["source_channel"] == "FakeArtistVEVO"
    assert video["existing_track_id"] is None


def test_preview_is_cached_and_expires_after_ttl(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos["dQw4w9WgXcQ"] = fake_video("dQw4w9WgXcQ")
    app_for(admin_client).state.downloader = fake
    now = [0.0]
    app_for(admin_client).state.preview_cache = PreviewCache(ttl_s=600, clock=lambda: now[0])

    first = admin_client.post("/api/import/preview", json={"url": VIDEO_URL})
    second = admin_client.post("/api/import/preview", json={"url": VIDEO_URL})
    assert first.status_code == 200
    assert second.status_code == 200
    assert [call for call in fake.calls if call[0] == "video_info"] == [("video_info", "dQw4w9WgXcQ")]

    now[0] = 601.0
    third = admin_client.post("/api/import/preview", json={"url": VIDEO_URL})
    assert third.status_code == 200
    assert len([call for call in fake.calls if call[0] == "video_info"]) == 2


def test_watch_with_list_without_mode_needs_choice(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import/preview", json={"url": WATCH_WITH_LIST_URL})

    assert response.status_code == 200
    assert response.json() == {
        "kind": "needs_choice",
        "video_id": "dQw4w9WgXcQ",
        "playlist_id": PLAYLIST_ID,
    }
    assert fake.calls == []


def test_watch_with_list_mode_playlist(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.playlists[PLAYLIST_ID] = PlaylistInfo(
        playlist_id=PLAYLIST_ID,
        title="My Playlist",
        channel="Some Channel",
        entries=[
            PlaylistEntry(youtube_id="aaaaaaaaaaa", title="Song A", duration_s=100, available=True, raw={})
        ],
    )
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import/preview", json={"url": WATCH_WITH_LIST_URL, "mode": "playlist"})

    assert response.status_code == 200
    body = response.json()
    assert body["kind"] == "playlist"
    assert body["playlist"]["youtube_playlist_id"] == PLAYLIST_ID
    assert body["playlist"]["title"] == "My Playlist"
    assert body["playlist"]["count"] == 1
    assert [call for call in fake.calls if call[0] == "playlist_info"] == [("playlist_info", PLAYLIST_ID)]


def test_watch_with_list_mode_video(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos["dQw4w9WgXcQ"] = fake_video("dQw4w9WgXcQ")
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import/preview", json={"url": WATCH_WITH_LIST_URL, "mode": "video"})

    assert response.status_code == 200
    assert response.json()["kind"] == "video"
    assert [call for call in fake.calls if call[0] == "video_info"] == [("video_info", "dQw4w9WgXcQ")]


def test_playlist_preview_marks_private_entry_unavailable(admin_client: TestClient) -> None:
    playlist_id = "PLplaylist3entries0"
    fake = FakeDownloader()
    fake.playlists[playlist_id] = PlaylistInfo(
        playlist_id=playlist_id,
        title="Three Songs",
        channel="Channel",
        entries=[
            PlaylistEntry(youtube_id="aaaaaaaaaaa", title="Song A", duration_s=100, available=True, raw={}),
            PlaylistEntry(
                youtube_id="bbbbbbbbbbb", title="[Private video]", duration_s=None, available=False, raw={}
            ),
            PlaylistEntry(youtube_id="ccccccccccc", title="Song C", duration_s=200, available=True, raw={}),
        ],
    )
    app_for(admin_client).state.downloader = fake

    response = admin_client.post(
        "/api/import/preview", json={"url": f"https://www.youtube.com/playlist?list={playlist_id}"}
    )

    assert response.status_code == 200
    playlist = response.json()["playlist"]
    assert playlist["count"] == 3
    assert playlist["truncated"] is False
    assert len(playlist["entries"]) == 3
    private = next(entry for entry in playlist["entries"] if entry["title"] == "[Private video]")
    assert private["available"] is False
    assert all(entry["available"] for entry in playlist["entries"] if entry["title"] != "[Private video]")


def test_playlist_preview_truncates_over_limit(admin_client: TestClient) -> None:
    playlist_id = "PLtruncated501entries"
    fake = FakeDownloader()
    fake.playlists[playlist_id] = PlaylistInfo(
        playlist_id=playlist_id,
        title="Big Playlist",
        channel="Channel",
        entries=[
            PlaylistEntry(
                youtube_id=f"vid{index:08d}", title=f"Song {index}", duration_s=1, available=True, raw={}
            )
            for index in range(PLAYLIST_LIMIT + 1)
        ],
    )
    app_for(admin_client).state.downloader = fake

    response = admin_client.post(
        "/api/import/preview", json={"url": f"https://www.youtube.com/playlist?list={playlist_id}"}
    )

    assert response.status_code == 200
    playlist = response.json()["playlist"]
    assert playlist["truncated"] is True
    assert playlist["count"] == PLAYLIST_LIMIT
    assert len(playlist["entries"]) == PLAYLIST_LIMIT


def test_get_playlist_info_requests_one_extra_entry() -> None:
    fake = _LimitRecordingFake()
    fake.playlists["PLlimitcheck123"] = PlaylistInfo(
        playlist_id="PLlimitcheck123", title="t", channel="c", entries=[]
    )

    get_playlist_info(fake, PreviewCache(), "PLlimitcheck123")

    assert fake.limits == [PLAYLIST_LIMIT + 1]


@pytest.mark.parametrize("status", ["pending", "ready", "failed"])
def test_existing_track_id_for_any_status(admin_client: TestClient, status: str) -> None:
    fake = FakeDownloader()
    fake.videos["dQw4w9WgXcQ"] = fake_video("dQw4w9WgXcQ")
    app_for(admin_client).state.downloader = fake
    with db_session(admin_client) as db:
        track_id = add_track(db, "dQw4w9WgXcQ", status=status)

    response = admin_client.post("/api/import/preview", json={"url": VIDEO_URL})

    assert response.status_code == 200
    assert response.json()["video"]["existing_track_id"] == track_id


def test_playlist_entries_get_existing_track_id(admin_client: TestClient) -> None:
    playlist_id = "PLexistingentry123"
    fake = FakeDownloader()
    fake.playlists[playlist_id] = PlaylistInfo(
        playlist_id=playlist_id,
        title="Mixed",
        channel="Channel",
        entries=[
            PlaylistEntry(youtube_id="dQw4w9WgXcQ", title="Song A", duration_s=100, available=True, raw={}),
            PlaylistEntry(youtube_id="zzzzzzzzzzz", title="Song B", duration_s=100, available=True, raw={}),
        ],
    )
    app_for(admin_client).state.downloader = fake
    with db_session(admin_client) as db:
        track_id = add_track(db, "dQw4w9WgXcQ")

    response = admin_client.post(
        "/api/import/preview", json={"url": f"https://www.youtube.com/playlist?list={playlist_id}"}
    )

    assert response.status_code == 200
    by_id = {entry["youtube_id"]: entry for entry in response.json()["playlist"]["entries"]}
    assert by_id["dQw4w9WgXcQ"]["existing_track_id"] == track_id
    assert by_id["zzzzzzzzzzz"]["existing_track_id"] is None


def test_invalid_url_returns_400(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import/preview", json={"url": "hello"})

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_url"
    assert fake.calls == []


def test_unsupported_url_returns_400(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import/preview", json={"url": "https://vimeo.com/1"})

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "unsupported_url"
    assert fake.calls == []


def test_download_error_returns_422_with_code(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    fake.videos["dQw4w9WgXcQ"] = DownloadError("video_private", "This video is private")
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import/preview", json={"url": VIDEO_URL})

    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "video_private"
    assert error["message"] == "This video is private"


def test_preview_requires_login(client: TestClient) -> None:
    response = client.post("/api/import/preview", json={"url": VIDEO_URL})

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "not_authenticated"


SOUNDCLOUD_TRACK_ID = "123456789"
SOUNDCLOUD_URL = "https://soundcloud.com/sc-artist/sc-song"


def register_soundcloud(fake: FakeDownloader, url: str = SOUNDCLOUD_URL) -> None:
    fake.urls[url] = fake_video(
        SOUNDCLOUD_TRACK_ID,
        title="SC Artist - SC Song",
        channel="SC Artist",
        duration_s=42,
        thumbnail="https://i1.sndcdn.com/artwork.jpg",
    )


def test_soundcloud_preview_returns_metadata(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    register_soundcloud(fake)
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import/preview", json={"url": "soundcloud.com/sc-artist/sc-song?si=x"})

    assert response.status_code == 200
    body = response.json()
    assert body["kind"] == "video"
    video = body["video"]
    assert video["youtube_id"] == SOUNDCLOUD_TRACK_ID
    assert video["title"] == "SC Song"
    assert video["artist"] == "SC Artist"
    assert video["duration_s"] == 42
    assert video["thumbnail_url"] == "https://i1.sndcdn.com/artwork.jpg"
    assert video["source_title"] == "SC Artist - SC Song"
    assert video["source_channel"] == "SC Artist"
    assert video["existing_track_id"] is None
    assert fake.calls == [("fetch_video_info", SOUNDCLOUD_URL)]


def test_soundcloud_preview_finds_existing_track(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    register_soundcloud(fake)
    app_for(admin_client).state.downloader = fake
    with db_session(admin_client) as db:
        track_id = add_track(db, SOUNDCLOUD_TRACK_ID, status="pending")

    response = admin_client.post("/api/import/preview", json={"url": SOUNDCLOUD_URL})

    assert response.status_code == 200
    assert response.json()["video"]["existing_track_id"] == track_id


def test_soundcloud_sets_url_returns_400(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    app_for(admin_client).state.downloader = fake

    response = admin_client.post(
        "/api/import/preview", json={"url": "https://soundcloud.com/sc-artist/sets/my-set"}
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "unsupported_url"
    assert fake.calls == []


def test_soundcloud_playlist_mode_returns_400(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    register_soundcloud(fake)
    app_for(admin_client).state.downloader = fake

    response = admin_client.post("/api/import/preview", json={"url": SOUNDCLOUD_URL, "mode": "playlist"})

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "unsupported_url"
    assert fake.calls == []
