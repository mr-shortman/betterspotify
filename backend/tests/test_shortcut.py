"""iOS shortcut import endpoint tests (task 073, SPEC §3.8, §8, appendix B "API tokens and shortcut")."""

from collections.abc import Callable
from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from betterspotify.downloader import PlaylistEntry, PlaylistInfo
from betterspotify.events import Event
from betterspotify.models import ImportJob, Playlist, Track, User
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import db_session

VIDEO_ID = "dQw4w9WgXcQ"
VIDEO_URL = f"https://youtu.be/{VIDEO_ID}"
PLAYLIST_ID = "PLshortcutplaylist1"


class EventRecorder:
    def __init__(self) -> None:
        self.events: list[Event] = []

    def publish(self, event: Event) -> None:
        self.events.append(event)


class WakeRecorder:
    def __init__(self) -> None:
        self.woken = 0

    def wake(self) -> None:
        self.woken += 1


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def setup_client(
    app: FastAPI,
    client_factory: Callable[[str], TestClient],
    username: str = "alice",
) -> tuple[TestClient, str, User]:
    owner = client_factory(username)
    token = owner.post("/api/me/tokens", json={"name": "iPhone"}).json()["token"]
    with db_session(owner) as db:
        user = db.scalar(select(User).where(User.username == username))
        assert user is not None
        return owner, token, user


def test_shortcut_import_creates_job_publishes_events_and_wakes_worker(
    app: FastAPI, client_factory: Callable[[str], TestClient]
) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app.state.downloader = fake
    recorder = EventRecorder()
    app.state.events = recorder
    worker = WakeRecorder()
    app.state.worker = worker
    _, token, user = setup_client(app, client_factory)

    raw = TestClient(app)
    response = raw.post(
        "/api/shortcut/import",
        json={"url": VIDEO_URL},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 201
    assert response.json() == {"title": "Fake Song", "kind": "video", "already_in_library": False}
    with db_session(raw) as db:
        job = db.scalar(select(ImportJob).order_by(ImportJob.id.desc()))
        assert job is not None
        assert job.user_id == user.id
        assert job.type == "video"
        assert job.url == f"https://www.youtube.com/watch?v={VIDEO_ID}"
        track = db.scalar(select(Track).where(Track.youtube_id == VIDEO_ID))
        assert track is not None
        assert track.status == "pending"
        assert track.added_by == user.id
        track_id = track.id
        job_ref = job.id
    job_events = [event for event in recorder.events if event.type == "job"]
    track_events = [event for event in recorder.events if event.type == "track"]
    assert len(job_events) == 1
    assert job_events[0].user_id == user.id
    assert job_events[0].data["id"] == job_ref
    assert job_events[0].data["status"] == "queued"
    assert len(track_events) == 1
    assert track_events[0].data == {"id": track_id, "youtube_id": VIDEO_ID, "status": "pending"}
    assert worker.woken == 1


def test_shortcut_import_same_link_twice_reports_already_in_library(
    app: FastAPI, client_factory: Callable[[str], TestClient]
) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app.state.downloader = fake
    _, token, _ = setup_client(app, client_factory)
    raw = TestClient(app)
    headers = {"Authorization": f"Bearer {token}"}

    first = raw.post("/api/shortcut/import", json={"url": VIDEO_URL}, headers=headers)
    second = raw.post("/api/shortcut/import", json={"url": VIDEO_URL}, headers=headers)

    assert first.status_code == 201
    assert first.json()["already_in_library"] is False
    assert second.status_code == 201
    assert second.json() == {"title": "Fake Song", "kind": "video", "already_in_library": True}


def test_shortcut_video_with_list_parameter_imports_video(
    app: FastAPI, client_factory: Callable[[str], TestClient]
) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app.state.downloader = fake
    _, token, _ = setup_client(app, client_factory)
    raw = TestClient(app)

    response = raw.post(
        "/api/shortcut/import",
        json={"url": f"https://www.youtube.com/watch?v={VIDEO_ID}&list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 201
    assert response.json() == {"title": "Fake Song", "kind": "video", "already_in_library": False}
    with db_session(raw) as db:
        job = db.scalar(select(ImportJob).order_by(ImportJob.id.desc()))
        assert job is not None
        assert job.type == "video"
        assert job.playlist_id is None
        assert len(job.items) == 1
        assert job.items[0].youtube_id == VIDEO_ID


def test_shortcut_playlist_link_creates_playlist(
    app: FastAPI, client_factory: Callable[[str], TestClient]
) -> None:
    playlist_id = PLAYLIST_ID
    entry_id = "sc000000001"
    fake = FakeDownloader()
    fake.playlists[playlist_id] = PlaylistInfo(
        playlist_id=playlist_id,
        title="Shortcut Mix",
        channel="Some Channel",
        entries=[
            PlaylistEntry(
                youtube_id=entry_id,
                title="Artist X - Song Y",
                duration_s=120,
                available=True,
                raw={"title": "Artist X - Song Y", "channel": "Some Channel"},
            )
        ],
    )
    app.state.downloader = fake
    _, token, user = setup_client(app, client_factory)
    raw = TestClient(app)

    response = raw.post(
        "/api/shortcut/import",
        json={"url": f"https://www.youtube.com/playlist?list={playlist_id}"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 201
    assert response.json() == {"title": "Shortcut Mix", "kind": "playlist", "already_in_library": False}
    with db_session(raw) as db:
        job = db.scalar(select(ImportJob).order_by(ImportJob.id.desc()))
        assert job is not None
        assert job.type == "playlist"
        assert job.playlist_id is not None
        playlist = db.get(Playlist, job.playlist_id)
        assert playlist is not None
        assert playlist.name == "Shortcut Mix"
        assert playlist.owner_id == user.id
        assert playlist.visibility == "private"
        assert playlist.source_youtube_playlist_id == playlist_id


def test_shortcut_extracts_url_from_text(app: FastAPI, client_factory: Callable[[str], TestClient]) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app.state.downloader = fake
    _, token, _ = setup_client(app, client_factory)
    raw = TestClient(app)

    response = raw.post(
        "/api/shortcut/import",
        json={"url": f"Look at this: {VIDEO_URL}."},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 201
    assert response.json()["title"] == "Fake Song"
    with db_session(raw) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == VIDEO_ID))
        assert track is not None
    assert [call for call in fake.calls if call[0] == "video_info"] == [("video_info", VIDEO_ID)]


def test_shortcut_rejects_missing_or_wrong_token_even_with_session_cookie(
    app: FastAPI, admin_client: TestClient
) -> None:
    raw = TestClient(app)
    assert raw.post("/api/shortcut/import", json={"url": VIDEO_URL}).status_code == 401
    wrong = raw.post(
        "/api/shortcut/import", json={"url": VIDEO_URL}, headers={"Authorization": "Bearer bs_nope"}
    )
    assert wrong.status_code == 401
    assert wrong.json()["error"]["code"] == "not_authenticated"

    no_header = admin_client.post("/api/shortcut/import", json={"url": VIDEO_URL})
    assert no_header.status_code == 401
    assert no_header.json()["error"]["code"] == "not_authenticated"
    wrong_header = admin_client.post(
        "/api/shortcut/import",
        json={"url": VIDEO_URL},
        headers={"Authorization": "Bearer bs_nope"},
    )
    assert wrong_header.status_code == 401
    assert wrong_header.json()["error"]["code"] == "not_authenticated"


def test_shortcut_error_codes_and_body_validation(
    app: FastAPI, client_factory: Callable[[str], TestClient]
) -> None:
    fake = FakeDownloader()
    app.state.downloader = fake
    _, token, _ = setup_client(app, client_factory)
    raw = TestClient(app)
    headers = {"Authorization": f"Bearer {token}"}

    unsupported = raw.post("/api/shortcut/import", json={"url": "https://example.com"}, headers=headers)
    assert unsupported.status_code == 400
    assert unsupported.json()["error"]["code"] == "unsupported_url"

    unknown_id = "zzzzzzzzzzz"
    unavailable = raw.post(
        "/api/shortcut/import",
        json={"url": f"https://youtu.be/{unknown_id}"},
        headers=headers,
    )
    assert unavailable.status_code == 422
    assert unavailable.json()["error"]["code"] == "video_unavailable"

    for url in ("", "x" * 2001):
        invalid = raw.post("/api/shortcut/import", json={"url": url}, headers=headers)
        assert invalid.status_code == 422
        assert invalid.json()["error"]["code"] == "validation_error"


def test_origin_check_still_applies_to_import_and_subpaths(app: FastAPI) -> None:
    with TestClient(app) as raw:
        import_response = raw.post("/api/import", json={"url": VIDEO_URL, "mode": "video"})
        assert import_response.status_code == 403
        assert import_response.json()["error"]["code"] == "bad_origin"

        subpath = raw.post("/api/shortcut/import/x", json={"url": VIDEO_URL})
        assert subpath.status_code == 403
        assert subpath.json()["error"]["code"] == "bad_origin"
