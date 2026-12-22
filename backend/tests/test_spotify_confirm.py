"""Spotify import confirm tests (task 056, SPEC §3.6, appendix B "Spotify imports")."""

import asyncio
from collections.abc import Callable
from datetime import datetime
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from betterspotify.catalog import search_track_ids
from betterspotify.events import Event
from betterspotify.models import (
    ImportJob,
    Playlist,
    PlaylistTrack,
    SpotifyImport,
    SpotifyImportTrack,
    SpotifyTrackMatch,
    Track,
    User,
    utcnow,
)
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session

PLAYLIST_ID = "37i9dQZF1DX4UtSsGT1Sbe"
IMPORT_URL = f"https://open.spotify.com/playlist/{PLAYLIST_ID}"
NEW_ID = "newvid000001"
READY_ID = "readyvid0001"
FAILED_ID = "failedvid001"


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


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


def candidate(
    youtube_id: str, title: str = "Candidate title", channel: str = "Some Channel"
) -> dict[str, Any]:
    return {
        "youtube_id": youtube_id,
        "title": title,
        "channel": channel,
        "duration_s": 200,
        "thumbnail_url": None,
        "source": "search",
        "score": 90,
        "breakdown": {"title": 40, "artist": 20, "duration": 20, "channel": 10, "penalty": 0},
        "penalty_words": [],
    }


def make_import(
    db: Any,
    user_id: int,
    rows: list[dict[str, Any]],
    *,
    name: str = "Road Trip",
    status: str = "review",
) -> SpotifyImport:
    imp = SpotifyImport(
        user_id=user_id,
        source="link",
        url=IMPORT_URL,
        name=name,
        spotify_playlist_id=PLAYLIST_ID,
        cover_url=None,
        status=status,
        total=len(rows),
        searched=len(rows),
        truncated=False,
        created_at=utcnow(),
    )
    imp.tracks = [
        SpotifyImportTrack(
            position=position,
            spotify_track_id=row.get("spotify_track_id"),
            title=row["title"],
            artists=row.get("artists", ["Artist"]),
            album=row.get("album"),
            year=row.get("year"),
            duration_ms=row.get("duration_ms"),
            source_added_at=row.get("source_added_at"),
            search_status="done",
            candidates=row.get("candidates", []),
            selected_youtube_id=row.get("selected_youtube_id"),
        )
        for position, row in enumerate(rows)
    ]
    db.add(imp)
    db.commit()
    db.refresh(imp)
    return imp


def admin_id(client: TestClient) -> int:
    with db_session(client) as db:
        user = db.scalar(select(User).where(User.username == "admin"))
        assert user is not None
        return user.id


def four_row_import(client: TestClient) -> SpotifyImport:
    settings = app_for(client).state.settings
    with db_session(client) as db:
        create_track(
            db,
            settings,
            READY_ID,
            title="Ready Song",
            artist="Ready Artist",
            status="ready",
            with_file=False,
        )
        failed = create_track(
            db,
            settings,
            FAILED_ID,
            title="Failed Song",
            artist="Failed Artist",
            status="failed",
            with_file=False,
        )
        failed.error_code = "video_unavailable"
        failed.error = "gone"
        db.commit()
        return make_import(
            db,
            admin_id(client),
            [
                {
                    "spotify_track_id": "sp-new",
                    "title": "Spotify New Song",
                    "artists": ["Spotify Artist", "Feature"],
                    "album": "Spotify Album",
                    "year": 2020,
                    "duration_ms": 201_400,
                    "candidates": [candidate(NEW_ID, "New video title", "New Channel")],
                    "selected_youtube_id": NEW_ID,
                },
                {
                    "spotify_track_id": "sp-ready",
                    "title": "Ready Song",
                    "artists": ["Ready Artist"],
                    "candidates": [candidate(READY_ID)],
                    "selected_youtube_id": READY_ID,
                },
                {
                    "spotify_track_id": "sp-skip",
                    "title": "Skipped Song",
                    "artists": ["Someone"],
                    "candidates": [],
                    "selected_youtube_id": None,
                },
                {
                    "spotify_track_id": "sp-failed",
                    "title": "Failed Song",
                    "artists": ["Failed Artist"],
                    "candidates": [candidate(FAILED_ID)],
                    "selected_youtube_id": FAILED_ID,
                },
            ],
        )


def test_confirm_creates_playlist_job_and_items(admin_client: TestClient) -> None:
    imp = four_row_import(admin_client)

    response = admin_client.post(f"/api/spotify-imports/{imp.id}/confirm")

    assert response.status_code == 201
    job = response.json()
    assert job["type"] == "playlist"
    assert job["url"] == IMPORT_URL
    assert job["title"] == "Road Trip"
    assert job["status"] == "queued"
    assert job["total"] == 3
    assert job["done"] == 1
    assert job["failed"] == 0
    assert job["skipped"] == 0
    assert [item["position"] for item in job["items"]] == [0, 1, 2]
    assert [item["status"] for item in job["items"]] == ["queued", "reused", "queued"]
    assert [item["youtube_id"] for item in job["items"]] == [NEW_ID, READY_ID, FAILED_ID]
    assert [item["title"] for item in job["items"]] == ["Spotify New Song", "Ready Song", "Failed Song"]

    with db_session(admin_client) as db:
        playlist = db.get(Playlist, job["playlist_id"])
        assert playlist is not None
        assert playlist.owner_id == admin_id(admin_client)
        assert playlist.name == "Road Trip"
        assert playlist.visibility == "private"
        assert playlist.source_spotify_playlist_id == PLAYLIST_ID
        entries = list(
            db.scalars(
                select(PlaylistTrack)
                .where(PlaylistTrack.playlist_id == playlist.id)
                .order_by(PlaylistTrack.position)
            )
        )
        assert len(entries) == 3
        assert [entry.position for entry in entries] == [0, 1, 2]
        tracks_by_item = [db.get(Track, item["track_id"]) for item in job["items"]]
        assert all(track is not None for track in tracks_by_item)
        assert [entry.track_id for entry in entries] == [track.id for track in tracks_by_item if track]
        failed = db.scalar(select(Track).where(Track.youtube_id == FAILED_ID))
        assert failed is not None
        assert failed.status == "pending"
        assert failed.error_code is None
        assert failed.error is None
        refreshed = db.get(SpotifyImport, imp.id)
        assert refreshed is not None
        assert refreshed.status == "imported"
        assert refreshed.job_id == job["id"]
        assert refreshed.playlist_id == playlist.id
        persisted_job = db.get(ImportJob, job["id"])
        assert persisted_job is not None
        assert persisted_job.playlist_id == playlist.id


def test_confirm_new_track_takes_spotify_metadata_and_is_searchable(admin_client: TestClient) -> None:
    imp = four_row_import(admin_client)

    response = admin_client.post(f"/api/spotify-imports/{imp.id}/confirm")
    assert response.status_code == 201

    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == NEW_ID))
        assert track is not None
        assert track.title == "Spotify New Song"
        assert track.artist.name == "Spotify Artist"
        assert track.album is not None
        assert track.album.title == "Spotify Album"
        assert track.year == 2020
        assert track.duration_s == 201
        assert track.status == "pending"
        assert track.needs_metadata is False
        assert track.source_title == "New video title"
        assert track.source_channel == "New Channel"
        assert search_track_ids(db, "Spotify New Song", 10) == [track.id]


def test_confirm_worker_completes_job_and_keeps_spotify_title(admin_client: TestClient) -> None:
    imp = four_row_import(admin_client)
    fake = FakeDownloader()
    fake.videos[NEW_ID] = fake_video(NEW_ID, title="Totally Different Video Title", channel="Uploader")
    fake.videos[FAILED_ID] = fake_video(FAILED_ID, title="Failed Upload", channel="Uploader")
    app_for(admin_client).state.downloader = fake

    response = admin_client.post(f"/api/spotify-imports/{imp.id}/confirm")
    assert response.status_code == 201
    job_id = response.json()["id"]
    asyncio.run(app_for(admin_client).state.worker.run_until_idle())

    job_response = admin_client.get(f"/api/import/jobs/{job_id}")
    assert job_response.status_code == 200
    finished = job_response.json()
    assert finished["status"] == "done"
    assert finished["done"] == 3
    assert finished["failed"] == 0
    assert [item["status"] for item in finished["items"]] == ["done", "reused", "done"]
    with db_session(admin_client) as db:
        track = db.scalar(select(Track).where(Track.youtube_id == NEW_ID))
        assert track is not None
        assert track.status == "ready"
        assert track.title == "Spotify New Song"
        assert track.artist.name == "Spotify Artist"
        assert track.album is not None
        assert track.album.title == "Spotify Album"


def test_confirm_same_video_twice_is_reused_and_added_once(admin_client: TestClient) -> None:
    with db_session(admin_client) as db:
        imp = make_import(
            db,
            admin_id(admin_client),
            [
                {
                    "spotify_track_id": "sp-1",
                    "title": "First Song",
                    "candidates": [candidate(NEW_ID)],
                    "selected_youtube_id": NEW_ID,
                },
                {
                    "spotify_track_id": "sp-2",
                    "title": "Second Song",
                    "candidates": [candidate(NEW_ID)],
                    "selected_youtube_id": NEW_ID,
                },
            ],
        )

    response = admin_client.post(f"/api/spotify-imports/{imp.id}/confirm")
    assert response.status_code == 201
    job = response.json()
    assert [item["status"] for item in job["items"]] == ["queued", "reused"]
    assert job["items"][0]["track_id"] == job["items"][1]["track_id"]

    with db_session(admin_client) as db:
        playlist = db.get(Playlist, job["playlist_id"])
        assert playlist is not None
        entries = list(db.scalars(select(PlaylistTrack).where(PlaylistTrack.playlist_id == playlist.id)))
        assert len(entries) == 1
        assert len(list(db.scalars(select(Track).where(Track.youtube_id == NEW_ID)))) == 1


def test_confirm_remembers_matches_and_later_pick_overwrites(admin_client: TestClient) -> None:
    other_id = "othervid0001"
    with db_session(admin_client) as db:
        first = make_import(
            db,
            admin_id(admin_client),
            [
                {
                    "spotify_track_id": "sp-same",
                    "title": "Song One",
                    "candidates": [candidate(NEW_ID)],
                    "selected_youtube_id": NEW_ID,
                },
                {
                    "spotify_track_id": "sp-other",
                    "title": "Song Two",
                    "candidates": [candidate("unrelated001")],
                    "selected_youtube_id": "unrelated001",
                },
            ],
        )
    assert admin_client.post(f"/api/spotify-imports/{first.id}/confirm").status_code == 201

    with db_session(admin_client) as db:
        rows = list(db.scalars(select(SpotifyTrackMatch).order_by(SpotifyTrackMatch.spotify_track_id)))
        assert [(row.spotify_track_id, row.youtube_id) for row in rows] == [
            ("sp-other", "unrelated001"),
            ("sp-same", NEW_ID),
        ]

        second = make_import(
            db,
            admin_id(admin_client),
            [
                {
                    "spotify_track_id": "sp-same",
                    "title": "Song One",
                    "candidates": [candidate(other_id)],
                    "selected_youtube_id": other_id,
                }
            ],
        )
    assert admin_client.post(f"/api/spotify-imports/{second.id}/confirm").status_code == 201

    with db_session(admin_client) as db:
        matches = list(
            db.scalars(select(SpotifyTrackMatch).where(SpotifyTrackMatch.spotify_track_id == "sp-same"))
        )
        assert len(matches) == 1
        assert matches[0].youtube_id == other_id
        assert matches[0].updated_at is not None


def test_confirm_state_and_selection_errors(admin_client: TestClient) -> None:
    with db_session(admin_client) as db:
        searching = make_import(
            db,
            admin_id(admin_client),
            [
                {
                    "title": "Song",
                    "candidates": [candidate(NEW_ID)],
                    "selected_youtube_id": NEW_ID,
                }
            ],
            status="searching",
        )
        empty = make_import(
            db,
            admin_id(admin_client),
            [
                {
                    "title": "Song",
                    "candidates": [candidate(NEW_ID)],
                    "selected_youtube_id": None,
                }
            ],
        )
        playlists_before = db.scalar(select(func.count()).select_from(Playlist))
        jobs_before = db.scalar(select(func.count()).select_from(ImportJob))

    not_ready = admin_client.post(f"/api/spotify-imports/{searching.id}/confirm")
    assert not_ready.status_code == 409
    assert not_ready.json()["error"]["code"] == "spotify_import_not_ready"

    nothing = admin_client.post(f"/api/spotify-imports/{empty.id}/confirm")
    assert nothing.status_code == 400
    assert nothing.json()["error"]["code"] == "nothing_selected"
    with db_session(admin_client) as db:
        assert db.scalar(select(func.count()).select_from(Playlist)) == playlists_before
        assert db.scalar(select(func.count()).select_from(ImportJob)) == jobs_before

    with db_session(admin_client) as db:
        ready = make_import(
            db,
            admin_id(admin_client),
            [
                {
                    "title": "Song",
                    "candidates": [candidate(NEW_ID)],
                    "selected_youtube_id": NEW_ID,
                }
            ],
        )
    assert admin_client.post(f"/api/spotify-imports/{ready.id}/confirm").status_code == 201
    second = admin_client.post(f"/api/spotify-imports/{ready.id}/confirm")
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "spotify_import_done"


def test_confirm_other_users_import_is_not_found(
    admin_client: TestClient, client_factory: Callable[[str], TestClient]
) -> None:
    imp = four_row_import(admin_client)
    stranger = client_factory("stranger")

    response = stranger.post(f"/api/spotify-imports/{imp.id}/confirm")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "spotify_import_not_found"
    with db_session(admin_client) as db:
        refreshed = db.get(SpotifyImport, imp.id)
        assert refreshed is not None
        assert refreshed.status == "review"


def test_confirm_publishes_events_and_wakes_worker(admin_client: TestClient) -> None:
    imp = four_row_import(admin_client)
    app = app_for(admin_client)
    recorder = EventRecorder()
    worker = FakeWorker()
    app.state.events = recorder
    app.state.worker = cast(Any, worker)

    response = admin_client.post(f"/api/spotify-imports/{imp.id}/confirm")

    assert response.status_code == 201
    job = response.json()
    assert [event.type for event in recorder.events] == [
        "job",
        "track",
        "track",
        "spotify_import",
        "changed",
    ]
    assert recorder.events[-1].data["playlist_id"] == job["playlist_id"]
    job_event, first_track_event, second_track_event, import_event = recorder.events[:4]
    assert job_event.user_id == admin_id(admin_client)
    assert job_event.data["id"] == job["id"]
    assert job_event.data["status"] == "queued"
    assert first_track_event.user_id is None
    assert first_track_event.data["youtube_id"] == NEW_ID
    assert first_track_event.data["status"] == "pending"
    assert second_track_event.user_id is None
    assert second_track_event.data["youtube_id"] == FAILED_ID
    assert second_track_event.data["status"] == "pending"
    assert import_event.user_id == admin_id(admin_client)
    assert import_event.data["status"] == "imported"
    assert import_event.data["job_id"] == job["id"]
    assert import_event.data["playlist_id"] == job["playlist_id"]
    assert worker.wakes == 1


def test_confirm_sets_playlist_entry_added_at_from_spotify(admin_client: TestClient) -> None:
    first_added = datetime(2022, 5, 6, 7, 8, 9)
    second_added = datetime(2021, 1, 2, 3, 4, 5)
    with db_session(admin_client) as db:
        imp = make_import(
            db,
            admin_id(admin_client),
            [
                {
                    "spotify_track_id": "sp-newest",
                    "title": "Newest Song",
                    "source_added_at": first_added,
                    "candidates": [candidate(NEW_ID)],
                    "selected_youtube_id": NEW_ID,
                },
                {
                    "spotify_track_id": "sp-older",
                    "title": "Older Song",
                    "source_added_at": second_added,
                    "candidates": [candidate(READY_ID)],
                    "selected_youtube_id": READY_ID,
                },
                {
                    "spotify_track_id": "sp-missing",
                    "title": "Missing Date Song",
                    "source_added_at": None,
                    "candidates": [candidate(FAILED_ID)],
                    "selected_youtube_id": FAILED_ID,
                },
            ],
        )
    before = utcnow()

    response = admin_client.post(f"/api/spotify-imports/{imp.id}/confirm")
    after = utcnow()

    assert response.status_code == 201
    job = response.json()
    with db_session(admin_client) as db:
        entries = list(
            db.scalars(
                select(PlaylistTrack)
                .where(PlaylistTrack.playlist_id == job["playlist_id"])
                .order_by(PlaylistTrack.position)
            )
        )
        assert [entry.position for entry in entries] == [0, 1, 2]
        assert [entry.added_at for entry in entries[:2]] == [first_added, second_added]
        assert before <= entries[2].added_at <= after
