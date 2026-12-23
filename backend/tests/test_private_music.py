"""Private tracks: nobody but their user notices them, not even an admin. `bob` has the private music, the
admin looks for it."""

import asyncio
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from betterspotify.config import Settings
from betterspotify.events import Event
from betterspotify.models import (
    Artist,
    ImportJob,
    ImportJobItem,
    Like,
    PlayHistory,
    PlaylistTrack,
    SpotifyTrackMatch,
    Track,
    User,
    utcnow,
)
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session
from tests.player_helpers import Player, drain
from tests.test_bridge import FakeBridge, add_kitchen, output
from tests.test_spotify_confirm import NEW_ID, make_import
from tests.test_spotify_confirm import candidate as spotify_candidate
from tests.test_uploads import make_file, upload
from tests.test_ytmusic_api import album_id, release, song, use_music, vid

VIDEO_ID = "dQw4w9WgXcQ"
OTHER_ID = "aN3nP1MbKo0"
Factory = Callable[[str, str], TestClient]


@pytest.fixture
def bob(admin_client: TestClient, client_factory: Callable[[str], TestClient]) -> TestClient:
    return client_factory("bob")


@pytest.fixture
def fake(admin_client: TestClient) -> FakeDownloader:
    downloader = FakeDownloader()
    for youtube_id in (VIDEO_ID, OTHER_ID):
        downloader.videos[youtube_id] = fake_video(youtube_id)
    app_of(admin_client).state.downloader = downloader
    return downloader


def app_of(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def user_id(client: TestClient) -> int:
    value: int = client.get("/api/auth/me").json()["id"]
    return value


def code(response: Any) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


def run_worker(client: TestClient) -> None:
    asyncio.run(app_of(client).state.worker.run_until_idle())


def load(client: TestClient, youtube_id: str = VIDEO_ID, **body: Any) -> dict[str, Any]:
    url = f"https://www.youtube.com/watch?v={youtube_id}"
    response = client.post("/api/import", json={"url": url, "mode": "video", **body})
    assert response.status_code == 201, response.text
    result: dict[str, Any] = response.json()
    return result


def titles(client: TestClient) -> list[str]:
    return [track["title"] for track in client.get("/api/tracks").json()["items"]]


def private_song(bob: TestClient, settings: Settings, **values: Any) -> int:
    owner = user_id(bob)
    values = {"title": "Secret", "artist": "Hidden", "album": "Vault"} | values
    with db_session(bob) as db:
        return create_track(db, settings, VIDEO_ID, added_by=owner, private_to=owner, **values).id


def shared_song(client: TestClient, settings: Settings, youtube_id: str = VIDEO_ID, **values: Any) -> int:
    owner = user_id(client)
    with db_session(client) as db:
        return create_track(db, settings, youtube_id, added_by=owner, **values).id


def visibility(client: TestClient, track_id: int, private: bool) -> Any:
    return client.put(f"/api/tracks/{track_id}/visibility", json={"private": private})


# --- nobody else sees it --------------------------------------------------------------------------------


def test_owner_has_the_track_everywhere(bob: TestClient, settings: Settings) -> None:
    track_id = private_song(bob, settings)
    track = bob.get(f"/api/tracks/{track_id}").json()
    assert (track["private"], track["can_delete"], track["can_make_private"]) == (True, True, False)
    assert titles(bob) == ["Secret"]
    found = bob.get("/api/search?q=secret").json()
    assert [track["id"] for track in found["tracks"]] == [track_id]
    assert [artist["name"] for artist in bob.get("/api/artists").json()] == ["Hidden"]
    album = bob.get(f"/api/albums/{track['album']['id']}").json()
    assert (album["track_count"], album["cover_youtube_id"]) == (1, VIDEO_ID)
    assert [track["id"] for track in bob.get("/api/home").json()["recently_added"]] == [track_id]
    for path in (f"/api/tracks/{track_id}/stream", f"/api/covers/{VIDEO_ID}"):
        response = bob.get(path)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "private, no-store"
    assert bob.put(f"/api/likes/{track_id}").status_code == 204
    assert [track["id"] for track in bob.get("/api/likes").json()] == [track_id]


def test_others_find_nothing(admin_client: TestClient, bob: TestClient, settings: Settings) -> None:
    track_id = private_song(bob, settings)
    track = bob.get(f"/api/tracks/{track_id}").json()
    artist_id, album = track["artist"]["id"], track["album"]["id"]

    assert titles(admin_client) == []
    assert all(user["track_count"] == 0 for user in admin_client.get("/api/users").json())
    assert admin_client.get(f"/api/tracks?ids={track_id}").json()["items"] == []
    for query in ("secret", "secrte", "hidden", "vault", "vualt"):
        assert admin_client.get(f"/api/tracks?query={query}").json()["items"] == []
        found = admin_client.get(f"/api/search?q={query}").json()
        assert (found["tracks"], found["artists"], found["albums"]) == ([], [], [])
    assert admin_client.get("/api/artists").json() == []
    assert admin_client.get("/api/albums").json() == []
    assert admin_client.get("/api/home").json()["recently_added"] == []

    http = admin_client
    not_found = (404, "track_not_found")
    assert code(http.get(f"/api/tracks/{track_id}")) == not_found
    assert code(http.get(f"/api/tracks/{track_id}/stream")) == not_found
    assert code(http.patch(f"/api/tracks/{track_id}", json={"title": "x"})) == not_found
    assert code(http.post(f"/api/tracks/{track_id}/source", json={"url": "x"})) == not_found
    assert code(visibility(http, track_id, False)) == not_found
    assert code(http.delete(f"/api/tracks/{track_id}")) == not_found
    assert code(http.put(f"/api/likes/{track_id}")) == not_found
    assert code(http.delete(f"/api/likes/{track_id}")) == not_found
    assert code(http.post("/api/history", json={"track_id": track_id, "played_ms": 60000})) == not_found
    playlist = http.post("/api/playlists", json={"name": "P"}).json()["id"]
    assert code(http.post(f"/api/playlists/{playlist}/tracks", json={"track_ids": [track_id]})) == not_found
    assert code(http.get(f"/api/covers/{VIDEO_ID}")) == (404, "cover_not_found")
    assert code(http.get(f"/api/albums/{album}")) == (404, "album_not_found")
    for response in (
        http.get(f"/api/artists/{artist_id}"),
        http.patch(f"/api/artists/{artist_id}", json={"name": "x"}),
        http.post(f"/api/artists/{artist_id}/merge", json={"into_id": artist_id}),
    ):
        assert code(response) == (404, "artist_not_found")


def test_counts_leave_private_tracks_out(
    admin_client: TestClient, bob: TestClient, settings: Settings
) -> None:
    shared_song(admin_client, settings, OTHER_ID, title="Open", artist="Hidden", album="Vault")
    private_song(bob, settings)
    for client, count in ((admin_client, 1), (bob, 2)):
        [artist] = client.get("/api/artists").json()
        [album] = client.get("/api/albums").json()
        assert (artist["track_count"], album["track_count"]) == (count, count)
        detail = client.get(f"/api/artists/{artist['id']}").json()
        assert (len(detail["tracks"]), detail["albums"][0]["track_count"]) == (count, count)
        assert len(client.get(f"/api/albums/{album['id']}").json()["tracks"]) == count
        assert client.get("/api/search?q=vault").json()["albums"][0]["track_count"] == count


def test_renaming_to_a_hidden_artist_tells_nothing(
    admin_client: TestClient, bob: TestClient, settings: Settings
) -> None:
    track_id = private_song(bob, settings)
    open_id = shared_song(admin_client, settings, OTHER_ID, title="Open", artist="Known")
    artist = admin_client.get(f"/api/tracks/{open_id}").json()["artist"]["id"]
    response = admin_client.patch(f"/api/artists/{artist}", json={"name": "Hidden"})
    assert (response.status_code, response.json()["track_count"]) == (200, 1)
    assert bob.get(f"/api/tracks/{track_id}").json()["artist"] == {"id": artist, "name": "Hidden"}
    with db_session(bob) as db:
        assert db.scalar(select(func.count(Artist.id))) == 1


def test_events_reach_only_the_owner(admin_client: TestClient, bob: TestClient, fake: FakeDownloader) -> None:
    player = Player(admin_client)
    admin = player.bus.subscribe(user_id(admin_client), is_admin=True)
    owner = player.bus.subscribe(user_id(bob), is_admin=False)
    load(bob, private=True)
    run_worker(bob)
    track_id = bob.get("/api/tracks").json()["items"][0]["id"]
    assert bob.patch(f"/api/tracks/{track_id}", json={"title": "New"}).status_code == 200
    assert bob.delete(f"/api/tracks/{track_id}").status_code == 204
    assert {event.type for event in drain(owner)} == {"job", "job_item", "track"}
    assert drain(admin) == []


def test_private_imports_are_not_in_the_overview_of_admins(
    admin_client: TestClient, bob: TestClient, fake: FakeDownloader
) -> None:
    private = load(bob, private=True)
    shared = load(bob, OTHER_ID, private=False)
    assert (private["private"], shared["private"]) == (True, False)
    listed = admin_client.get("/api/import/jobs?scope=all").json()
    assert [job["id"] for job in listed] == [shared["id"]]
    url = f"/api/import/jobs/{private['id']}"
    for response in (
        admin_client.get(url),
        admin_client.post(f"{url}/cancel"),
        admin_client.post(f"{url}/retry"),
        admin_client.post(f"{url}/archive"),
        admin_client.delete(url),
    ):
        assert code(response) == (404, "job_not_found")
    assert len(bob.get("/api/import/jobs").json()) == 2


# --- the same source of several users -------------------------------------------------------------------


def test_same_video_of_two_users(
    admin_client: TestClient, bob: TestClient, fake: FakeDownloader, settings: Settings
) -> None:
    load(bob, private=True)
    run_worker(bob)
    audio = settings.data_dir / "audio" / "dQ" / f"{VIDEO_ID}.m4a"
    first = audio.stat().st_ino

    preview = admin_client.post("/api/import/preview", json={"url": f"https://youtu.be/{VIDEO_ID}"}).json()
    assert preview["video"]["existing_track_id"] is None
    job = load(admin_client, private=False)
    assert job["items"][0]["status"] == "queued"
    run_worker(admin_client)
    # Really loaded, so that nobody notices; the file bob may be playing stays.
    assert [call for call in fake.calls if call[0] == "download"] == [("download", VIDEO_ID)] * 2
    assert audio.stat().st_ino == first

    [own] = [track for track in bob.get("/api/tracks").json()["items"] if track["private"]]
    [shared] = admin_client.get("/api/tracks").json()["items"]
    assert (shared["status"], shared["has_cover"], shared["private"]) == ("ready", True, False)
    assert admin_client.delete(f"/api/tracks/{shared['id']}").status_code == 204
    assert bob.get(f"/api/tracks/{own['id']}/stream").status_code == 200
    assert bob.get(f"/api/covers/{VIDEO_ID}").status_code == 200
    assert bob.delete(f"/api/tracks/{own['id']}").status_code == 204
    assert not audio.exists()
    assert list((settings.data_dir / "covers").iterdir()) == []


def test_a_shared_song_is_used_when_it_is_ready(
    admin_client: TestClient, bob: TestClient, fake: FakeDownloader
) -> None:
    load(admin_client)
    run_worker(admin_client)
    job = load(bob, private=True)
    assert job["items"][0]["status"] == "reused"
    assert len(titles(bob)) == 1


@pytest.mark.parametrize("status", ["pending", "failed"])
def test_an_unloaded_shared_song_is_not_touched(
    admin_client: TestClient, bob: TestClient, fake: FakeDownloader, settings: Settings, status: str
) -> None:
    """Loading it for bob would show everybody what he imports."""
    shared = shared_song(admin_client, settings, status=status, with_file=False)
    job = load(bob, private=True)
    assert job["items"][0]["status"] == "queued"
    assert job["items"][0]["track_id"] != shared
    assert admin_client.get(f"/api/tracks/{shared}").json()["status"] == status


def test_own_private_song_is_used_again(bob: TestClient, fake: FakeDownloader) -> None:
    load(bob, private=True)
    run_worker(bob)
    for private in (True, False):
        job = load(bob, private=private)
        assert (job["items"][0]["status"], job["private"]) == ("reused", True)


# --- all ways of importing ------------------------------------------------------------------------------


def test_default_of_the_user(bob: TestClient, fake: FakeDownloader) -> None:
    assert bob.get("/api/auth/me").json()["import_private"] is False
    assert load(bob)["private"] is False
    assert bob.patch("/api/me", json={"import_private": None}).status_code == 422
    assert bob.patch("/api/me", json={"import_private": True}).json()["import_private"] is True
    token = bob.post("/api/me/tokens", json={"name": "iPhone"}).json()["token"]
    response = TestClient(app_of(bob)).post(
        "/api/shortcut/import",
        json={"url": f"https://youtu.be/{OTHER_ID}"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 201
    assert [track["private"] for track in bob.get("/api/tracks").json()["items"]] == [True, False]


def test_album_and_artist(admin_client: TestClient, bob: TestClient, settings: Settings) -> None:
    shared = shared_song(admin_client, settings, vid(1), title="One", artist="Daft Punk")
    use_music(
        bob, release(1, "Discovery", song(1, "One"), song(2, "Two")), release(2, "Later", song(3, "Three"))
    )
    job = bob.post(f"/api/ytmusic/albums/{album_id(1)}/import", json={"private": True}).json()
    assert [item["status"] for item in job["items"]] == ["reused", "queued"]
    job = bob.post(
        "/api/ytmusic/artists/UCRr1xG_2WIDs18a6cIiCxeA/import",
        json={"album_ids": [album_id(2)], "private": True},
    ).json()
    assert job["private"] is True
    assert titles(admin_client) == ["One"]
    assert sorted(titles(bob)) == ["One", "Three", "Two"]
    # The shared song did not get the album of the private import.
    assert admin_client.get(f"/api/tracks/{shared}").json()["album"] is None
    songs = admin_client.get("/api/ytmusic/search?q=x").json()["songs"]
    assert [entry["existing_track_id"] for entry in songs] == [shared, None, None]


def test_spotify_import(admin_client: TestClient, bob: TestClient, settings: Settings) -> None:
    rows = [
        {
            "title": "Secret",
            "artists": ["Hidden"],
            "spotify_track_id": "spotify-1",
            "candidates": [spotify_candidate(NEW_ID)],
            "selected_youtube_id": NEW_ID,
        }
    ]
    with db_session(bob) as db:
        imp = make_import(db, user_id(bob), rows)
    response = bob.post(f"/api/spotify-imports/{imp.id}/confirm", json={"private": True})
    assert (response.status_code, response.json()["private"]) == (201, True)
    assert (titles(bob), titles(admin_client)) == (["Secret"], [])
    with db_session(bob) as db:  # what others would get proposed
        assert db.scalar(select(SpotifyTrackMatch)) is None


# --- own files ------------------------------------------------------------------------------------------


def start_import(client: TestClient, **body: Any) -> dict[str, Any]:
    response = client.post("/api/uploads/import", json=body)
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def test_same_file_of_two_users(admin_client: TestClient, bob: TestClient, tmp_path: Path) -> None:
    file = make_file(tmp_path / "a.mp3", title="Secret", artist="Hidden")
    upload(bob, file)
    assert start_import(bob, private=True)["job"]["private"] is True
    run_worker(bob)
    waiting = upload(admin_client, file)
    assert waiting["existing_track"] is None
    start_import(admin_client, private=False)
    run_worker(admin_client)
    assert [track["status"] for track in admin_client.get("/api/tracks").json()["items"]] == ["ready"]


def test_private_file_never_replaces_a_shared_song(
    admin_client: TestClient, bob: TestClient, settings: Settings, tmp_path: Path
) -> None:
    shared = shared_song(admin_client, settings, title="Halo", artist="Beyoncé")
    waiting = upload(bob, make_file(tmp_path / "a.mp3", title="Halo", artist="Beyoncé"))
    assert waiting["existing_track"]["private"] is False
    result = start_import(bob, private=True, replace=[waiting["id"]])
    assert (result["job"], result["waiting"]) == (None, 1)
    result = start_import(bob, private=True, keep=[waiting["id"]])
    assert (result["job"]["total"], result["waiting"]) == (1, 0)
    run_worker(bob)
    assert admin_client.get(f"/api/tracks/{shared}").json()["youtube_id"] == VIDEO_ID
    assert [track["private"] for track in bob.get("/api/tracks").json()["items"]] == [True, False]

    # The own version is the one a better file replaces.
    better = upload(bob, make_file(tmp_path / "b.flac", title="Halo", artist="Beyoncé"))
    assert better["existing_track"]["private"] is True
    start_import(bob, private=True, replace=[better["id"]])
    run_worker(bob)
    assert len(titles(bob)) == 2
    assert len(titles(admin_client)) == 1


# --- playlists ------------------------------------------------------------------------------------------


def test_playlist_hides_private_songs_from_others(
    admin_client: TestClient, bob: TestClient, settings: Settings
) -> None:
    ids = [
        shared_song(admin_client, settings, youtube_id, title=youtube_id, with_file=False)
        for youtube_id in ("aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc")
    ]
    secret = private_song(bob, settings)
    playlist = bob.post("/api/playlists", json={"name": "P", "visibility": "collaborative"}).json()["id"]
    url = f"/api/playlists/{playlist}"
    order = [ids[0], secret, ids[1]]
    assert bob.post(f"{url}/tracks", json={"track_ids": order}).json() == {"added": 3, "skipped": 0}

    def entries(client: TestClient) -> list[int]:
        detail = client.get(url).json()
        assert detail["track_count"] == len(detail["entries"])
        assert [entry["position"] for entry in detail["entries"]] == list(range(len(detail["entries"])))
        return [entry["track"]["id"] for entry in detail["entries"]]

    assert (entries(bob), entries(admin_client)) == (order, [ids[0], ids[1]])
    assert bob.get(url).json()["cover_youtube_ids"] == [VIDEO_ID]
    assert admin_client.get(url).json()["cover_youtube_ids"] == []

    # Others change only what they see; the private song keeps its place.
    assert admin_client.post(f"{url}/tracks", json={"track_ids": [ids[2]], "position": 1}).status_code == 200
    assert (entries(admin_client), entries(bob)) == (
        [ids[0], ids[2], ids[1]],
        [ids[0], secret, ids[2], ids[1]],
    )
    new_order = {"track_ids": [ids[1], ids[0], ids[2]]}
    assert admin_client.patch(f"{url}/tracks/order", json=new_order).status_code == 204
    assert entries(bob) == [ids[1], secret, ids[0], ids[2]]
    body = {"track_ids": [secret]}
    assert admin_client.request("DELETE", f"{url}/tracks", json=body).status_code == 204
    assert secret in entries(bob)
    assert bob.request("DELETE", f"{url}/tracks", json=body).status_code == 204
    assert secret not in entries(bob)


# --- playback -------------------------------------------------------------------------------------------


def test_queue_drops_private_songs_of_others(
    admin_client: TestClient, bob: TestClient, settings: Settings
) -> None:
    secret = private_song(bob, settings)
    hub = Player(admin_client).hub
    for client, expected in ((admin_client, set()), (bob, {secret})):
        with db_session(client) as db:
            assert hub._ready(db, user_id(client), [secret]) == expected
            assert hub._missing(db, user_id(client), [secret]) == {secret} - expected


def test_bridge_gets_private_songs_only_for_who_plays_on_it(
    admin_client: TestClient, bob: TestClient, settings: Settings
) -> None:
    secret = private_song(bob, settings)
    player = Player(admin_client)
    bridge = FakeBridge(player, admin_client)
    urls = (f"/api/bridge/tracks/{secret}/stream", f"/api/bridge/covers/{VIDEO_ID}")
    assert [bridge.http.get(url).status_code for url in urls] == [404, 404]
    bridge.connect()
    bridge.outputs(output())
    add_kitchen(bob)
    [item] = player.hub.outputs.items.values()
    item.user_id = user_id(bob)
    assert [bridge.http.get(url).status_code for url in urls] == [200, 200]


# --- sharing and hiding ---------------------------------------------------------------------------------


def test_share_and_hide_again(admin_client: TestClient, bob: TestClient, settings: Settings) -> None:
    track_id = private_song(bob, settings)
    player = Player(admin_client)
    admin = player.bus.subscribe(user_id(admin_client), is_admin=True)
    owner = player.bus.subscribe(user_id(bob), is_admin=False)

    def statuses(subscriber: Any) -> list[str]:
        events: list[Event] = drain(subscriber)
        return [event.data["status"] for event in events]

    shared = visibility(bob, track_id, False)
    assert (shared.status_code, shared.json()["private"], shared.json()["can_make_private"]) == (
        200,
        False,
        True,
    )
    assert titles(admin_client) == ["Secret"]
    assert admin_client.get(f"/api/tracks/{track_id}").json()["can_make_private"] is False
    assert (statuses(admin), statuses(owner)) == (["ready"], ["ready"])

    assert visibility(bob, track_id, True).json()["private"] is True
    assert titles(admin_client) == []
    assert (statuses(admin), statuses(owner)) == (["deleted"], ["ready"])
    assert visibility(bob, track_id, True).status_code == 200  # nothing to do


def test_hiding_takes_nothing_from_others(
    admin_client: TestClient, bob: TestClient, settings: Settings
) -> None:
    track_id = shared_song(bob, settings)
    assert code(visibility(admin_client, track_id, True)) == (403, "forbidden")
    in_use = (409, "track_used_by_others")

    admin_client.put(f"/api/likes/{track_id}")
    assert code(visibility(bob, track_id, True)) == in_use
    admin_client.delete(f"/api/likes/{track_id}")

    playlist = admin_client.post("/api/playlists", json={"name": "P"}).json()["id"]
    admin_client.post(f"/api/playlists/{playlist}/tracks", json={"track_ids": [track_id]})
    assert code(visibility(bob, track_id, True)) == in_use
    admin_client.delete(f"/api/playlists/{playlist}")

    # What the user has it in is no obstacle.
    own = bob.post("/api/playlists", json={"name": "P", "visibility": "shared"}).json()["id"]
    bob.post(f"/api/playlists/{own}/tracks", json={"track_ids": [track_id]})
    bob.put(f"/api/likes/{track_id}")
    assert visibility(bob, track_id, True).status_code == 200
    assert admin_client.get(f"/api/playlists/{own}").json()["entries"] == []
    assert len(bob.get(f"/api/playlists/{own}").json()["entries"]) == 1


def test_a_loading_track_cannot_change_sides(bob: TestClient, fake: FakeDownloader) -> None:
    track_id = load(bob, private=True)["items"][0]["track_id"]
    assert code(visibility(bob, track_id, False)) == (409, "track_busy")


def test_imports_of_others_forget_a_hidden_track(
    admin_client: TestClient, bob: TestClient, fake: FakeDownloader
) -> None:
    track_id = load(bob)["items"][0]["track_id"]
    run_worker(bob)
    job = load(admin_client)
    assert job["items"][0]["track_id"] == track_id
    assert visibility(bob, track_id, True).status_code == 200
    detail = admin_client.get(f"/api/import/jobs/{job['id']}").json()
    assert (detail["items"][0]["track_id"], detail["items"][0]["unresolved"]) == (None, False)


@pytest.mark.parametrize("shared_status", ["ready", "failed"])
def test_sharing_joins_a_track_with_the_same_source(
    admin_client: TestClient, bob: TestClient, settings: Settings, shared_status: str
) -> None:
    secret = private_song(bob, settings)
    ready = shared_status == "ready"
    shared = shared_song(admin_client, settings, status=shared_status, with_file=ready)
    both = bob.post("/api/playlists", json={"name": "both"}).json()["id"]
    one = bob.post("/api/playlists", json={"name": "one"}).json()["id"]
    bob.post(f"/api/playlists/{both}/tracks", json={"track_ids": [secret, shared]})
    bob.post(f"/api/playlists/{one}/tracks", json={"track_ids": [secret]})
    for track_id in (secret, shared):
        bob.put(f"/api/likes/{track_id}")
    with db_session(bob) as db:
        db.add(PlayHistory(user_id=user_id(bob), track_id=secret, played_at=utcnow(), played_ms=60000))
        db.commit()

    response = visibility(bob, secret, False)
    assert (response.status_code, response.json()["id"], response.json()["status"]) == (200, shared, "ready")
    assert admin_client.get(f"/api/tracks/{shared}/stream").status_code == 200
    with db_session(bob) as db:
        assert db.get(Track, secret) is None
        assert list(db.scalars(select(Like.track_id))) == [shared]
        assert list(db.scalars(select(PlayHistory.track_id))) == [shared]
        assert sorted(db.scalars(select(PlaylistTrack.playlist_id))) == [both, one]
        assert set(db.scalars(select(PlaylistTrack.track_id))) == {shared}


def test_replacing_the_source_of_a_private_track(
    admin_client: TestClient, bob: TestClient, fake: FakeDownloader, settings: Settings
) -> None:
    """The new source may be in the library already; that is no conflict and stays unknown to others."""
    secret = private_song(bob, settings)
    shared = shared_song(admin_client, settings, OTHER_ID)
    response = bob.post(f"/api/tracks/{secret}/source", json={"url": f"https://youtu.be/{OTHER_ID}"})
    assert (response.status_code, response.json()["private"]) == (200, True)
    run_worker(bob)
    assert not (settings.data_dir / "audio" / "dQ" / f"{VIDEO_ID}.m4a").exists()
    assert admin_client.get("/api/import/jobs?scope=all").json() == []
    assert bob.delete(f"/api/tracks/{secret}").status_code == 204
    assert admin_client.get(f"/api/tracks/{shared}/stream").status_code == 200


def test_deleting_a_user_deletes_their_private_music(
    admin_client: TestClient, bob: TestClient, settings: Settings
) -> None:
    private_song(bob, settings)
    kept = shared_song(bob, settings, OTHER_ID)
    assert admin_client.delete(f"/api/users/{user_id(bob)}").status_code == 204
    with db_session(admin_client) as db:
        assert list(db.scalars(select(Track.id))) == [kept]
        assert db.scalar(select(func.count(User.id))) == 1
        assert db.scalar(select(func.count(ImportJob.id))) == 0
        assert db.scalar(select(func.count(ImportJobItem.id))) == 0
    assert [file.name for file in (settings.data_dir / "audio").rglob("*.m4a")] == [f"{OTHER_ID}.m4a"]
    assert not list((settings.data_dir / "covers").glob(f"{VIDEO_ID}*"))
