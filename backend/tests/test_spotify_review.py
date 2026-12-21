"""Spotify review action tests (task 055, SPEC §3.6, appendix B "Spotify imports")."""

import asyncio
from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from betterspotify.config import Settings
from betterspotify.downloader import DownloadError, VideoInfo
from betterspotify.events import Event
from betterspotify.models import SpotifyImport, SpotifyImportTrack, SpotifyTrackMatch, User, utcnow
from betterspotify.spotify import SpotifyPlaylist
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session
from tests.spotify_fakes import FakeSpotifyClient, fake_spotify_playlist, fake_spotify_track

PLAYLIST_ID = "37i9dQZF1DX4UtSsGT1Sbe"
HUNGRY_TITLE = "Hungry Like the Wolf - 2009 Remaster"
HUNGRY_QUERY = "Duran Duran - Hungry Like the Wolf"
TOPIC_ID = "topicvid001"
OLD_ID = "oldvid00001"
LOW_ID = "lowvid00001"
LINK_ID = "dQw4w9WgXcQ"
UNKNOWN_ID = "unknownvid1"
KNOWN_ID = "abcdefghijk"
OTHER_ID = "othervid001"
SPOTIFY_TRACK_ID = "39lSeqnyjZJejRuaREfyLL"


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def use_downloader(client: TestClient, fake: FakeDownloader) -> FakeDownloader:
    app_for(client).state.downloader = fake
    return fake


def use_spotify(client: TestClient, fake: FakeSpotifyClient) -> FakeSpotifyClient:
    app_for(client).state.spotify_client = fake
    return fake


def single_hungry_playlist(*, spotify_id: str | None = None) -> SpotifyPlaylist:
    return fake_spotify_playlist(
        playlist_id=PLAYLIST_ID,
        name="Road Trip",
        tracks=[
            fake_spotify_track(
                HUNGRY_TITLE,
                ("Duran Duran",),
                album="Rio (Collector's Edition)",
                duration_ms=220626,
                spotify_id=spotify_id,
            )
        ],
    )


def create_import(client: TestClient, playlist: SpotifyPlaylist) -> dict:
    use_spotify(client, FakeSpotifyClient({PLAYLIST_ID: playlist}))
    response = client.post(
        "/api/spotify-imports", json={"url": f"https://open.spotify.com/playlist/{PLAYLIST_ID}"}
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


def low_video(youtube_id: str = LOW_ID) -> VideoInfo:
    return fake_video(
        youtube_id,
        title="Completely Different",
        channel="Some Channel",
        duration_s=50,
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


def test_patch_selects_second_candidate_null_and_rejects_unknown(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    fake.searches[HUNGRY_QUERY] = [topic_video(), low_video()]
    imp = create_import(admin_client, single_hungry_playlist())
    track_id = imp["tracks"][0]["id"]
    asyncio.run(app_for(admin_client).state.matcher.run_until_idle())

    response = admin_client.patch(
        f"/api/spotify-imports/{imp['id']}/tracks/{track_id}",
        json={"selected_youtube_id": LOW_ID},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["selected_youtube_id"] == LOW_ID
    assert [item["youtube_id"] for item in body["candidates"]] == [TOPIC_ID, LOW_ID]

    cleared = admin_client.patch(
        f"/api/spotify-imports/{imp['id']}/tracks/{track_id}",
        json={"selected_youtube_id": None},
    )
    assert cleared.status_code == 200
    assert cleared.json()["selected_youtube_id"] is None

    unknown = admin_client.patch(
        f"/api/spotify-imports/{imp['id']}/tracks/{track_id}",
        json={"selected_youtube_id": OTHER_ID},
    )
    assert unknown.status_code == 400
    assert unknown.json()["error"]["code"] == "not_a_candidate"


def test_search_with_own_query_replaces_candidates_and_selects_best(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    fake.searches[HUNGRY_QUERY] = [low_video(OLD_ID)]
    imp = create_import(admin_client, single_hungry_playlist())
    track_id = imp["tracks"][0]["id"]
    asyncio.run(app_for(admin_client).state.matcher.run_until_idle())

    query = "duran duran wolf official"
    fake.searches[query] = [topic_video(), low_video()]
    response = admin_client.post(
        f"/api/spotify-imports/{imp['id']}/tracks/{track_id}/search",
        json={"query": query},
    )
    assert response.status_code == 200
    body = response.json()
    assert ("search", query) in fake.calls
    assert body["query"] == query
    assert body["search_status"] == "done"
    assert body["error_code"] is None
    ids = [item["youtube_id"] for item in body["candidates"]]
    assert ids == [TOPIC_ID, LOW_ID]
    assert OLD_ID not in ids
    assert body["candidates"][0]["score"] >= 60
    assert body["selected_youtube_id"] == TOPIC_ID


def test_search_empty_body_uses_known_match_and_query_skips_it(
    admin_client: TestClient, settings: Settings
) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    with db_session(admin_client) as db:
        create_track(
            db, settings, KNOWN_ID, title="Hungry Like the Wolf", artist="Duran Duran", with_file=False
        )
        db.add(
            SpotifyTrackMatch(
                spotify_track_id=SPOTIFY_TRACK_ID,
                youtube_id=KNOWN_ID,
                updated_at=utcnow(),
            )
        )
        db.commit()
    imp = create_import(admin_client, single_hungry_playlist(spotify_id=SPOTIFY_TRACK_ID))
    track_id = imp["tracks"][0]["id"]
    url = f"/api/spotify-imports/{imp['id']}/tracks/{track_id}/search"

    known_response = admin_client.post(url, json={})
    assert known_response.status_code == 200
    known = known_response.json()
    assert known["selected_youtube_id"] == KNOWN_ID
    assert known["query"] is None
    assert len(known["candidates"]) == 1
    assert known["candidates"][0]["source"] == "known"
    assert not any(kind == "search" for kind, _ in fake.calls)

    fake.searches["x"] = [topic_video()]
    searched_response = admin_client.post(url, json={"query": "x"})
    assert searched_response.status_code == 200
    searched = searched_response.json()
    assert ("search", "x") in fake.calls
    assert searched["query"] == "x"
    assert [item["youtube_id"] for item in searched["candidates"]] == [TOPIC_ID]
    assert searched["selected_youtube_id"] == TOPIC_ID


def test_search_error_returns_200_and_keeps_old_candidates(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    fake.searches[HUNGRY_QUERY] = [topic_video()]
    imp = create_import(admin_client, single_hungry_playlist())
    track_id = imp["tracks"][0]["id"]
    asyncio.run(app_for(admin_client).state.matcher.run_until_idle())
    before = admin_client.get(f"/api/spotify-imports/{imp['id']}").json()["tracks"][0]["candidates"]

    fake.searches["broken"] = DownloadError("network_error", "connection lost")
    response = admin_client.post(
        f"/api/spotify-imports/{imp['id']}/tracks/{track_id}/search",
        json={"query": "broken"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["search_status"] == "failed"
    assert body["error_code"] == "network_error"
    assert body["query"] == "broken"
    assert body["candidates"] == before
    assert body["selected_youtube_id"] == TOPIC_ID


def test_link_adds_selected_candidate_and_rejects_playlist_and_unknown(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    fake.videos[LINK_ID] = fake_video(
        LINK_ID,
        title="zzzzzzzzzz",
        channel="qqqqqqqq",
        duration_s=221,
    )
    imp = create_import(admin_client, single_hungry_playlist())
    track_id = imp["tracks"][0]["id"]
    url = f"/api/spotify-imports/{imp['id']}/tracks/{track_id}/link"

    response = admin_client.post(url, json={"url": f"https://youtu.be/{LINK_ID}"})
    assert response.status_code == 200
    body = response.json()
    assert body["selected_youtube_id"] == LINK_ID
    assert body["search_status"] == "done"
    assert body["error_code"] is None
    assert len(body["candidates"]) == 1
    candidate = body["candidates"][0]
    assert candidate["youtube_id"] == LINK_ID
    assert candidate["source"] == "link"
    assert candidate["score"] == 20

    playlist = admin_client.post(url, json={"url": "https://www.youtube.com/playlist?list=PL1234567890"})
    assert playlist.status_code == 400
    assert playlist.json()["error"]["code"] == "unsupported_url"

    unknown = admin_client.post(url, json={"url": f"https://youtu.be/{UNKNOWN_ID}"})
    assert unknown.status_code == 422
    assert unknown.json()["error"]["code"] == "video_unavailable"


def test_later_search_keeps_link_candidate_and_selection(admin_client: TestClient) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    fake.videos[LINK_ID] = fake_video(
        LINK_ID,
        title="Completely Different",
        channel="Some Channel",
        duration_s=221,
    )
    imp = create_import(admin_client, single_hungry_playlist())
    track_id = imp["tracks"][0]["id"]
    base = f"/api/spotify-imports/{imp['id']}/tracks/{track_id}"
    linked = admin_client.post(f"{base}/link", json={"url": f"https://youtu.be/{LINK_ID}"})
    assert linked.status_code == 200

    fake.searches["another query"] = [topic_video()]
    response = admin_client.post(f"{base}/search", json={"query": "another query"})
    assert response.status_code == 200
    body = response.json()
    candidates = {item["youtube_id"]: item for item in body["candidates"]}
    assert set(candidates) == {LINK_ID, TOPIC_ID}
    assert candidates[LINK_ID]["source"] == "link"
    assert body["selected_youtube_id"] == LINK_ID


def test_review_actions_refuse_imported_import(admin_client: TestClient) -> None:
    imp = create_import(admin_client, single_hungry_playlist())
    track_id = imp["tracks"][0]["id"]
    with db_session(admin_client) as db:
        refreshed = db.get(SpotifyImport, imp["id"])
        assert refreshed is not None
        row = db.get(SpotifyImportTrack, track_id)
        assert row is not None
        row.candidates = [link_candidate(OTHER_ID, 80)]
        row.selected_youtube_id = OTHER_ID
        refreshed.status = "imported"
        db.commit()
    base = f"/api/spotify-imports/{imp['id']}/tracks/{track_id}"

    patch_response = admin_client.patch(base, json={"selected_youtube_id": OTHER_ID})
    search_response = admin_client.post(f"{base}/search", json={})
    link_response = admin_client.post(f"{base}/link", json={"url": f"https://youtu.be/{LINK_ID}"})
    for response in (patch_response, search_response, link_response):
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "spotify_import_done"


def test_review_actions_hide_other_users_import(admin_client: TestClient, client_factory) -> None:
    imp = create_import(admin_client, single_hungry_playlist())
    track_id = imp["tracks"][0]["id"]
    other = client_factory("other")
    base = f"/api/spotify-imports/{imp['id']}/tracks/{track_id}"

    patch_response = other.patch(base, json={"selected_youtube_id": None})
    search_response = other.post(f"{base}/search", json={})
    link_response = other.post(f"{base}/link", json={"url": f"https://youtu.be/{LINK_ID}"})
    for response in (patch_response, search_response, link_response):
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "spotify_import_not_found"


def test_link_on_only_pending_track_moves_import_to_review_and_publishes(
    admin_client: TestClient,
) -> None:
    fake = use_downloader(admin_client, FakeDownloader())
    fake.videos[LINK_ID] = fake_video(
        LINK_ID,
        title="Completely Different",
        channel="Some Channel",
        duration_s=221,
    )
    imp = create_import(admin_client, single_hungry_playlist())
    track_id = imp["tracks"][0]["id"]
    app = app_for(admin_client)
    with db_session(admin_client) as db:
        owner = db.scalar(select(User).where(User.username == "admin"))
        assert owner is not None
        owner_id = owner.id
    recorder = RecordingPublisher()
    app.state.events = recorder

    response = admin_client.post(
        f"/api/spotify-imports/{imp['id']}/tracks/{track_id}/link",
        json={"url": f"https://youtu.be/{LINK_ID}"},
    )
    assert response.status_code == 200

    with db_session(admin_client) as db:
        refreshed = db.get(SpotifyImport, imp["id"])
        assert refreshed is not None
        assert refreshed.status == "review"
        assert refreshed.searched == 1
        assert refreshed.total == 1
    assert [event.type for event in recorder.events] == ["spotify_import_track", "spotify_import"]
    assert all(event.user_id == owner_id for event in recorder.events)
    track_event, import_event = recorder.events
    assert track_event.data["import_id"] == imp["id"]
    assert track_event.data["track"]["selected_youtube_id"] == LINK_ID
    assert import_event.data["status"] == "review"
    assert import_event.data["searched"] == 1
