"""Spotify matcher tests."""

import asyncio
import contextlib
import time
from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

from homejam.config import Settings
from homejam.downloader import DownloadError, VideoInfo
from homejam.events import Event
from homejam.models import SpotifyImport, SpotifyImportTrack, SpotifyTrackMatch, Track, User, utcnow
from homejam.spotify import SpotifyPlaylist
from homejam.spotify_import import search_candidates
from homejam.spotify_matcher import SpotifyMatcher
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session
from tests.spotify_fakes import FakeSpotifyClient, fake_spotify_playlist, fake_spotify_track

PLAYLIST_ID = "37i9dQZF1DX4UtSsGT1Sbe"
PLAYLIST_URL = f"https://open.spotify.com/playlist/{PLAYLIST_ID}"
HUNGRY_TITLE = "Hungry Like the Wolf - 2009 Remaster"
HUNGRY_QUERY = "Duran Duran - Hungry Like the Wolf"
UNKNOWN_QUERY = "Nobody - Unknown Song"
TOPIC_ID = "topicvid001"
LIVE_ID = "livevid0001"
LOW_ID = "lowvid00001"
LINK_ID = "linkvid0001"
KNOWN_ID = "abcdefghijk"


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def use_spotify(client: TestClient, fake: FakeSpotifyClient) -> FakeSpotifyClient:
    app_for(client).state.spotify_client = fake
    return fake


def use_downloader(client: TestClient, fake: FakeDownloader) -> FakeDownloader:
    app_for(client).state.downloader = fake
    return fake


def hungry_playlist() -> SpotifyPlaylist:
    return fake_spotify_playlist(
        playlist_id=PLAYLIST_ID,
        name="Road Trip",
        tracks=[
            fake_spotify_track(
                HUNGRY_TITLE,
                ("Duran Duran",),
                album="Rio (Collector's Edition)",
                duration_ms=220626,
                spotify_id="39lSeqnyjZJejRuaREfyLL",
            ),
            fake_spotify_track("Unknown Song", ("Nobody",), duration_ms=200_000),
        ],
    )


def create_link_import(client: TestClient, playlist_id: str = PLAYLIST_ID) -> dict:
    response = client.post(
        "/api/spotify-imports", json={"url": f"https://open.spotify.com/playlist/{playlist_id}"}
    )
    assert response.status_code == 201
    return cast(dict, response.json())


def topic_video() -> VideoInfo:
    return fake_video(
        TOPIC_ID,
        title="Hungry Like the Wolf (2009 Remaster)",
        channel="Duran Duran - Topic",
        duration_s=221,
    )


def link_candidate(youtube_id: str, score: int, source: str = "link") -> dict:
    return {
        "youtube_id": youtube_id,
        "title": "Candidate title",
        "channel": "Candidate channel",
        "duration_s": 200,
        "thumbnail_url": None,
        "source": source,
        "score": score,
        "breakdown": {"title": 40, "artist": 20, "duration": 20, "channel": 10, "penalty": 0},
        "penalty_words": [],
    }


class RecordingPublisher:
    def __init__(self) -> None:
        self.events: list[Event] = []

    def publish(self, event: Event) -> None:
        self.events.append(event)


class FakeMatcher:
    def __init__(self) -> None:
        self.wakes = 0

    def wake(self) -> None:
        self.wakes += 1


def test_run_until_idle_searches_sorts_and_selects(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    use_spotify(admin_client, FakeSpotifyClient({PLAYLIST_ID: hungry_playlist()}))
    live = fake_video(
        LIVE_ID,
        title="Duran Duran - Hungry Like the Wolf (Live)",
        channel="Some Channel",
        duration_s=212,
    )
    low = fake_video(
        LOW_ID,
        title="Completely Different",
        channel="Some Channel",
        duration_s=50,
    )
    fake.searches[HUNGRY_QUERY] = [live, topic_video()]
    fake.searches[UNKNOWN_QUERY] = [low]
    imp = create_link_import(admin_client)

    asyncio.run(app_for(admin_client).state.matcher.run_until_idle())

    with db_session(admin_client) as db:
        refreshed = db.get(SpotifyImport, imp["id"])
        assert refreshed is not None
        assert refreshed.status == "review"
        assert refreshed.searched == 2
        assert refreshed.total == 2
        first, second = sorted(refreshed.tracks, key=lambda item: item.position)
        assert first.search_status == "done"
        assert first.query == HUNGRY_QUERY
        assert [item["youtube_id"] for item in first.candidates] == [TOPIC_ID, LIVE_ID]
        scores = [item["score"] for item in first.candidates]
        assert scores[0] == 100
        assert scores[0] > scores[1]
        assert first.selected_youtube_id == TOPIC_ID
        assert first.candidates[0]["source"] == "search"
        assert first.candidates[0]["breakdown"] == {
            "title": 45,
            "artist": 25,
            "duration": 20,
            "channel": 10,
            "penalty": 0,
        }
        assert first.error_code is None
        assert second.search_status == "done"
        assert second.query == UNKNOWN_QUERY
        assert len(second.candidates) == 1
        assert second.candidates[0]["youtube_id"] == LOW_ID
        assert second.candidates[0]["score"] < 60
        assert second.selected_youtube_id is None


def test_events_per_track_addressed_to_owner(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    use_spotify(admin_client, FakeSpotifyClient({PLAYLIST_ID: hungry_playlist()}))
    fake.searches[HUNGRY_QUERY] = [topic_video()]
    fake.searches[UNKNOWN_QUERY] = [
        fake_video(LOW_ID, title="Completely Different", channel="Some Channel", duration_s=50)
    ]
    imp = create_link_import(admin_client)
    app = app_for(admin_client)
    with db_session(admin_client) as db:
        owner = db.scalar(select(User).where(User.username == "admin"))
        assert owner is not None
        owner_id = owner.id
    recorder = RecordingPublisher()
    matcher = SpotifyMatcher(app.state.sessionmaker, lambda: fake, recorder)
    asyncio.run(matcher.run_until_idle())

    types = [event.type for event in recorder.events]
    assert types == [
        "spotify_import_track",
        "spotify_import",
        "spotify_import_track",
        "spotify_import",
    ]
    assert all(event.user_id == owner_id for event in recorder.events)
    track_events = [event for event in recorder.events if event.type == "spotify_import_track"]
    import_events = [event for event in recorder.events if event.type == "spotify_import"]
    assert all(event.data["import_id"] == imp["id"] for event in track_events)
    assert [event.data["track"]["position"] for event in track_events] == [0, 1]
    assert all(event.data["track"]["search_status"] == "done" for event in track_events)
    assert [event.data["searched"] for event in import_events] == [1, 2]
    assert import_events[-1].data["status"] == "review"


def test_search_order_older_import_then_position(admin_client: TestClient) -> None:
    old_id = "aaaaaaaaaaaaaaaaaaaaaa"
    new_id = "bbbbbbbbbbbbbbbbbbbbbb"
    fake = use_downloader(admin_client, FakeDownloader())
    use_spotify(
        admin_client,
        FakeSpotifyClient(
            {
                old_id: fake_spotify_playlist(
                    playlist_id=old_id,
                    name="Old",
                    tracks=[
                        fake_spotify_track("First Song", ("Artist One",)),
                        fake_spotify_track("Second Song", ("Artist Two",)),
                    ],
                ),
                new_id: fake_spotify_playlist(
                    playlist_id=new_id,
                    name="New",
                    tracks=[fake_spotify_track("Third Song", ("Artist Three",))],
                ),
            }
        ),
    )
    create_link_import(admin_client, old_id)
    create_link_import(admin_client, new_id)

    asyncio.run(app_for(admin_client).state.matcher.run_until_idle())

    queries = [value for kind, value in fake.calls if kind == "search"]
    assert queries == [
        "Artist One - First Song",
        "Artist Two - Second Song",
        "Artist Three - Third Song",
    ]


def test_known_match_skips_search_and_deleted_track_falls_back(
    admin_client: TestClient, settings: Settings
) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    use_spotify(admin_client, FakeSpotifyClient({PLAYLIST_ID: hungry_playlist()}))
    with db_session(admin_client) as db:
        library = create_track(
            db,
            settings,
            KNOWN_ID,
            title="Hungry Like the Wolf",
            artist="Duran Duran",
            with_file=False,
        )
        library_id = library.id
        db.add(
            SpotifyTrackMatch(
                spotify_track_id="39lSeqnyjZJejRuaREfyLL",
                youtube_id=KNOWN_ID,
                updated_at=utcnow(),
            )
        )
        db.commit()
    first = create_link_import(admin_client)

    asyncio.run(app_for(admin_client).state.matcher.run_until_idle())

    assert not any(kind == "search" and value == HUNGRY_QUERY for kind, value in fake.calls)
    with db_session(admin_client) as db:
        refreshed = db.get(SpotifyImport, first["id"])
        assert refreshed is not None
        first_row = sorted(refreshed.tracks, key=lambda item: item.position)[0]
        assert first_row.search_status == "done"
        assert first_row.query is None
        assert first_row.error_code is None
        assert first_row.selected_youtube_id == KNOWN_ID
        assert len(first_row.candidates) == 1
        known = first_row.candidates[0]
        assert known["youtube_id"] == KNOWN_ID
        assert known["source"] == "known"
        assert known["score"] == 100
        assert known["title"] == "Hungry Like the Wolf"
        assert known["channel"] == "Duran Duran"
        assert known["thumbnail_url"] is None
        db.delete(db.get(Track, library_id))
        db.commit()

    fake.searches[HUNGRY_QUERY] = [topic_video()]
    fake.searches[UNKNOWN_QUERY] = []
    second = create_link_import(admin_client)
    asyncio.run(app_for(admin_client).state.matcher.run_until_idle())

    assert any(kind == "search" and value == HUNGRY_QUERY for kind, value in fake.calls)
    with db_session(admin_client) as db:
        refreshed = db.get(SpotifyImport, second["id"])
        assert refreshed is not None
        first_row = sorted(refreshed.tracks, key=lambda item: item.position)[0]
        assert first_row.search_status == "done"
        assert first_row.query == HUNGRY_QUERY
        assert first_row.selected_youtube_id != "abcdefghijk"
        assert all(item["source"] != "known" for item in first_row.candidates)
        assert first_row.selected_youtube_id == TOPIC_ID


def test_search_error_fails_track_and_continues(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    use_spotify(admin_client, FakeSpotifyClient({PLAYLIST_ID: hungry_playlist()}))
    fake.searches[HUNGRY_QUERY] = DownloadError("bot_detected", "Sign in to confirm you are not a bot")
    fake.searches[UNKNOWN_QUERY] = [
        fake_video(LOW_ID, title="Completely Different", channel="Some Channel", duration_s=50)
    ]
    imp = create_link_import(admin_client)

    asyncio.run(app_for(admin_client).state.matcher.run_until_idle())

    queries = [value for kind, value in fake.calls if kind == "search"]
    assert queries == [HUNGRY_QUERY, UNKNOWN_QUERY]
    with db_session(admin_client) as db:
        refreshed = db.get(SpotifyImport, imp["id"])
        assert refreshed is not None
        assert refreshed.status == "review"
        assert refreshed.searched == 2
        first, second = sorted(refreshed.tracks, key=lambda item: item.position)
        assert first.search_status == "failed"
        assert first.error_code == "bot_detected"
        assert first.query == HUNGRY_QUERY
        assert first.candidates == []
        assert first.selected_youtube_id is None
        assert second.search_status == "done"
        assert second.error_code is None


def test_a_youtube_music_pause_keeps_tracks_pending(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    use_spotify(admin_client, FakeSpotifyClient({PLAYLIST_ID: hungry_playlist()}))
    fake.searches[HUNGRY_QUERY] = DownloadError("ytmusic_rate_limited", "paused")
    imp = create_link_import(admin_client)

    asyncio.run(app_for(admin_client).state.matcher.run_until_idle())

    assert [value for kind, value in fake.calls if kind == "search"] == [HUNGRY_QUERY]
    with db_session(admin_client) as db:
        refreshed = db.get(SpotifyImport, imp["id"])
        assert refreshed is not None
        assert refreshed.status == "searching"
        assert [(row.search_status, row.error_code) for row in refreshed.tracks] == [("pending", None)] * 2

    fake.searches[HUNGRY_QUERY] = [topic_video()]
    asyncio.run(app_for(admin_client).state.matcher.run_until_idle())

    with db_session(admin_client) as db:
        refreshed = db.get(SpotifyImport, imp["id"])
        assert refreshed is not None
        assert refreshed.status == "review"
        assert [row.search_status for row in refreshed.tracks] == ["done", "done"]


def test_unexpected_error_marks_track_unknown_error(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    use_spotify(admin_client, FakeSpotifyClient({PLAYLIST_ID: hungry_playlist()}))
    fake.searches[HUNGRY_QUERY] = RuntimeError("boom")  # type: ignore[assignment]
    fake.searches[UNKNOWN_QUERY] = []
    imp = create_link_import(admin_client)

    asyncio.run(app_for(admin_client).state.matcher.run_until_idle())

    with db_session(admin_client) as db:
        refreshed = db.get(SpotifyImport, imp["id"])
        assert refreshed is not None
        assert refreshed.status == "review"
        assert refreshed.searched == 2
        first = sorted(refreshed.tracks, key=lambda item: item.position)[0]
        assert first.search_status == "failed"
        assert first.error_code == "unknown_error"


def test_search_candidates_keeps_selected_link_candidate(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    use_spotify(admin_client, FakeSpotifyClient({PLAYLIST_ID: hungry_playlist()}))
    fake.searches[HUNGRY_QUERY] = [
        topic_video(),
        fake_video(
            LINK_ID,
            title="Hungry Like the Wolf (2009 Remaster)",
            channel="Duran Duran - Topic",
            duration_s=221,
        ),
    ]
    imp = create_link_import(admin_client)
    with db_session(admin_client) as db:
        row = db.scalar(select(SpotifyImportTrack).where(SpotifyImportTrack.import_id == imp["id"]))
        assert row is not None
        row.candidates = [link_candidate(LINK_ID, 10, source="link")]
        row.selected_youtube_id = LINK_ID
        row.query = "previous query"
        db.commit()

        search_candidates(db, fake, 1, row, query=None)

        assert row.search_status == "done"
        assert row.error_code is None
        assert row.query == HUNGRY_QUERY
        assert [item["youtube_id"] for item in row.candidates] == [TOPIC_ID, LINK_ID]
        link = row.candidates[1]
        assert link["source"] == "link"
        assert link["score"] == 10
        assert row.selected_youtube_id == LINK_ID


def test_create_api_wakes_matcher(admin_client: TestClient) -> None:
    fake_matcher = FakeMatcher()
    app = app_for(admin_client)
    app.state.matcher = fake_matcher
    use_spotify(admin_client, FakeSpotifyClient({PLAYLIST_ID: hungry_playlist()}))

    create_link_import(admin_client)
    assert fake_matcher.wakes == 1

    response = admin_client.post(
        "/api/spotify-imports/csv",
        files={
            "file": (
                "tracks.csv",
                b"Track Name,Artist Name(s)\nSong,Artist\n",
                "text/csv",
            )
        },
    )
    assert response.status_code == 201
    assert fake_matcher.wakes == 2


def test_run_loop_survives_an_error(admin_client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    matcher = app_for(admin_client).state.matcher
    matcher.error_pause = 0
    calls: list[None] = []

    def next_pending() -> None:
        calls.append(None)
        if len(calls) == 1:
            raise OperationalError("SELECT", {}, Exception("database is locked"))
        matcher.wake()

    monkeypatch.setattr(matcher, "next_pending", next_pending)

    async def scenario() -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(matcher.run(), 0.3)

    asyncio.run(scenario())
    assert len(calls) > 1


def test_run_loop_wakes_via_api_and_searches(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    use_spotify(admin_client, FakeSpotifyClient({PLAYLIST_ID: hungry_playlist()}))
    fake.searches[HUNGRY_QUERY] = [topic_video()]
    fake.searches[UNKNOWN_QUERY] = []
    app = app_for(admin_client)
    recorder = RecordingPublisher()
    matcher = SpotifyMatcher(app.state.sessionmaker, lambda: fake, recorder, poll_interval=30)
    app.state.matcher = matcher

    async def scenario() -> None:
        task = asyncio.create_task(matcher.run())
        try:
            await asyncio.sleep(0.1)
            imp = create_link_import(admin_client)
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                with db_session(admin_client) as db:
                    refreshed = db.get(SpotifyImport, imp["id"])
                    if refreshed is not None and refreshed.status == "review":
                        return
                await asyncio.sleep(0.05)
            raise AssertionError("the matcher never finished the import")
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    asyncio.run(scenario())
    assert len([event for event in recorder.events if event.type == "spotify_import"]) == 2
