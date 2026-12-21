"""Spotify import API tests (task 053, SPEC §3.6, appendix B "Spotify imports")."""

from collections.abc import Callable
from dataclasses import replace
from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from betterspotify.models import SpotifyImport, SpotifyImportTrack
from betterspotify.spotify import (
    SpotifyError,
    SpotifyPlaylist,
    canonical_artist_url,
    canonical_playlist_url,
)
from betterspotify.spotify_import import refresh_spotify_import
from tests.helpers import create_track, db_session
from tests.spotify_fakes import FakeSpotifyClient, fake_spotify_playlist, fake_spotify_track

PLAYLIST_ID = "37i9dQZF1DX4UtSsGT1Sbe"
PLAYLIST_URL = f"https://open.spotify.com/playlist/{PLAYLIST_ID}"
ARTIST_ID = "1Xyo4u8uXC1cM7sEhH4uY"
ARTIST_URL = f"https://open.spotify.com/artist/{ARTIST_ID}"
CSV_DATA = (
    b"Track URI,Track Name,Album Name,Artist Name(s),Release Date,Duration (ms)\n"
    b"spotify:track:39lSeqnyjZJejRuaREfyLL,Hungry Like the Wolf,Rio,Duran Duran,1982-05-10,220626\n"
)


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def use_spotify(client: TestClient, fake: FakeSpotifyClient) -> FakeSpotifyClient:
    app_for(client).state.spotify_client = fake
    return fake


def three_track_playlist() -> SpotifyPlaylist:
    return fake_spotify_playlist(
        playlist_id=PLAYLIST_ID,
        name="Road Trip",
        tracks=[
            replace(
                fake_spotify_track("Song One", ("Artist A",), album="Album A", spotify_id="track1"),
                added_at="2024-03-02T01:02:03Z",
            ),
            fake_spotify_track("Song Two", ("Artist B", "Artist C"), duration_ms=180_000),
            fake_spotify_track("Song Three", ("Artist D",), duration_ms=None),
        ],
    )


def create_link_import(client: TestClient, playlist_id: str = PLAYLIST_ID) -> dict:
    response = client.post(
        "/api/spotify-imports", json={"url": f"https://open.spotify.com/playlist/{playlist_id}"}
    )
    assert response.status_code == 201
    return cast(dict, response.json())


def candidate(youtube_id: str, score: int, source: str = "search") -> dict:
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


def test_create_from_link(admin_client: TestClient) -> None:
    playlist = three_track_playlist()
    fake = use_spotify(
        admin_client,
        FakeSpotifyClient({PLAYLIST_ID: playlist}),
    )

    response = admin_client.post("/api/spotify-imports", json={"url": PLAYLIST_URL})

    assert response.status_code == 201
    imp = response.json()
    assert imp["source"] == "link"
    assert imp["url"] == canonical_playlist_url(PLAYLIST_ID)
    assert imp["name"] == "Road Trip"
    assert imp["spotify_playlist_id"] == PLAYLIST_ID
    assert imp["cover_url"] is None
    assert imp["status"] == "searching"
    assert imp["total"] == 3
    assert imp["searched"] == 0
    assert imp["truncated"] is False
    assert imp["job_id"] is None
    assert imp["playlist_id"] is None
    assert imp["created_at"].endswith("Z")
    assert fake.calls == [PLAYLIST_ID]
    assert [row["position"] for row in imp["tracks"]] == [0, 1, 2]
    for row in imp["tracks"]:
        assert row["search_status"] == "pending"
        assert row["candidates"] == []
        assert row["selected_youtube_id"] is None
        assert row["error_code"] is None
        assert row["query"] is None
    assert imp["tracks"][0]["spotify_track_id"] == "track1"
    assert imp["tracks"][0]["artists"] == ["Artist A"]
    assert imp["tracks"][0]["album"] == "Album A"
    assert imp["tracks"][0]["year"] is None
    assert imp["tracks"][0]["duration_ms"] == 200_000
    assert imp["tracks"][0]["added_at"] == "2024-03-02T01:02:03Z"
    assert imp["tracks"][1]["artists"] == ["Artist B", "Artist C"]
    assert imp["tracks"][1]["added_at"] is None
    assert imp["tracks"][2]["duration_ms"] is None
    assert imp["tracks"][2]["added_at"] is None


def test_create_from_artist_link(admin_client: TestClient) -> None:
    artist = fake_spotify_playlist(
        playlist_id=None,
        name="The Weeknd",
        tracks=[
            fake_spotify_track("Blinding Lights", ("The Weeknd",), album="After Hours", spotify_id="a1"),
            fake_spotify_track("Starboy", ("The Weeknd", "Daft Punk"), spotify_id="a2"),
        ],
    )
    fake = use_spotify(admin_client, FakeSpotifyClient(artists={ARTIST_ID: artist}))

    response = admin_client.post("/api/spotify-imports", json={"url": ARTIST_URL})

    assert response.status_code == 201
    imp = response.json()
    assert imp["source"] == "link"
    assert imp["url"] == canonical_artist_url(ARTIST_ID)
    assert imp["name"] == "The Weeknd"
    assert imp["spotify_playlist_id"] is None
    assert imp["status"] == "searching"
    assert imp["total"] == 2
    assert imp["searched"] == 0
    assert imp["tracks"][0]["position"] == 0
    assert imp["tracks"][0]["title"] == "Blinding Lights"
    assert imp["tracks"][0]["spotify_track_id"] == "a1"
    assert imp["tracks"][0]["album"] == "After Hours"
    assert imp["tracks"][1]["position"] == 1
    assert imp["tracks"][1]["title"] == "Starboy"
    assert imp["tracks"][1]["artists"] == ["The Weeknd", "Daft Punk"]
    assert imp["tracks"][1]["search_status"] == "pending"
    assert fake.calls == [ARTIST_ID]
    assert fake.artist_calls == [ARTIST_ID]

    uri_response = admin_client.post("/api/spotify-imports", json={"url": f"spotify:artist:{ARTIST_ID}"})
    assert uri_response.status_code == 201
    assert uri_response.json()["url"] == ARTIST_URL
    assert uri_response.json()["spotify_playlist_id"] is None


def test_create_artist_link_errors(admin_client: TestClient) -> None:
    use_spotify(
        admin_client,
        FakeSpotifyClient(
            artists={
                ARTIST_ID: SpotifyError("spotify_unavailable", "Update the artist hash"),
            }
        ),
    )
    response = admin_client.post("/api/spotify-imports", json={"url": ARTIST_URL})
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "spotify_unavailable"
    assert response.json()["error"]["message"] == "Update the artist hash"


def test_create_link_errors(admin_client: TestClient) -> None:
    fake = use_spotify(
        admin_client,
        FakeSpotifyClient(
            {
                PLAYLIST_ID: SpotifyError("spotify_unavailable", "Spotify is down"),
                "empty00000000000000000": SpotifyError("empty_playlist", "No usable tracks"),
            }
        ),
    )

    unknown = admin_client.post(
        "/api/spotify-imports",
        json={"url": "https://open.spotify.com/playlist/unknown000000000000000"},
    )
    assert unknown.status_code == 404
    assert unknown.json()["error"]["code"] == "spotify_playlist_not_found"

    unavailable = admin_client.post("/api/spotify-imports", json={"url": PLAYLIST_URL})
    assert unavailable.status_code == 502
    assert unavailable.json()["error"]["code"] == "spotify_unavailable"
    assert unavailable.json()["error"]["message"] == "Spotify is down"

    empty = admin_client.post(
        "/api/spotify-imports",
        json={"url": "https://open.spotify.com/playlist/empty00000000000000000"},
    )
    assert empty.status_code == 422
    assert empty.json()["error"]["code"] == "empty_playlist"
    assert empty.json()["error"]["message"] == "No usable tracks"

    calls_before = list(fake.calls)
    youtube = admin_client.post(
        "/api/spotify-imports",
        json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
    )
    assert youtube.status_code == 400
    assert youtube.json()["error"]["code"] == "unsupported_url"

    invalid = admin_client.post("/api/spotify-imports", json={"url": "hello"})
    assert invalid.status_code == 400
    assert invalid.json()["error"]["code"] == "invalid_url"
    assert fake.calls == calls_before


def test_create_from_csv_name_and_url(admin_client: TestClient) -> None:
    response = admin_client.post(
        "/api/spotify-imports/csv",
        files={"file": ("Road Trip.csv", CSV_DATA, "text/csv")},
    )
    assert response.status_code == 201
    imp = response.json()
    assert imp["name"] == "Road Trip"
    assert imp["source"] == "csv"
    assert imp["url"] == "Road Trip.csv"
    assert imp["spotify_playlist_id"] is None
    assert imp["status"] == "searching"
    assert imp["total"] == 1
    assert imp["searched"] == 0
    assert imp["tracks"][0]["title"] == "Hungry Like the Wolf"
    assert imp["tracks"][0]["artists"] == ["Duran Duran"]
    assert imp["tracks"][0]["spotify_track_id"] == "39lSeqnyjZJejRuaREfyLL"
    assert imp["tracks"][0]["year"] == 1982
    assert imp["tracks"][0]["duration_ms"] == 220626
    assert imp["tracks"][0]["added_at"] is None

    named = admin_client.post(
        "/api/spotify-imports/csv",
        files={"file": ("Road Trip.csv", CSV_DATA, "text/csv")},
        data={"name": "Summer"},
    )
    assert named.status_code == 201
    assert named.json()["name"] == "Summer"
    assert named.json()["url"] == "Road Trip.csv"


def test_csv_errors(admin_client: TestClient) -> None:
    too_large = admin_client.post(
        "/api/spotify-imports/csv",
        files={"file": ("big.csv", b"x" * (3 * 1024 * 1024), "text/csv")},
    )
    assert too_large.status_code == 413
    assert too_large.json()["error"]["code"] == "too_large"

    no_artist = admin_client.post(
        "/api/spotify-imports/csv",
        files={"file": ("bad.csv", b"Track Name,Album\nSong,Album\n", "text/csv")},
    )
    assert no_artist.status_code == 400
    assert no_artist.json()["error"]["code"] == "invalid_csv"


def test_list_and_detail_permissions(
    admin_client: TestClient, client_factory: Callable[[str], TestClient]
) -> None:
    playlist = three_track_playlist()
    use_spotify(
        admin_client,
        FakeSpotifyClient({PLAYLIST_ID: playlist}),
    )
    owner = client_factory("owner")
    stranger = client_factory("stranger")

    first = create_link_import(owner)
    second = create_link_import(owner)
    admin_import = create_link_import(admin_client)

    listed = owner.get("/api/spotify-imports")
    assert listed.status_code == 200
    assert [imp["id"] for imp in listed.json()] == [second["id"], first["id"]]

    admin_listed = admin_client.get("/api/spotify-imports")
    assert admin_listed.status_code == 200
    assert [imp["id"] for imp in admin_listed.json()] == [admin_import["id"]]

    assert owner.get(f"/api/spotify-imports/{first['id']}").status_code == 200
    for other_client in (stranger, admin_client):
        denied = other_client.get(f"/api/spotify-imports/{first['id']}")
        assert denied.status_code == 404
        assert denied.json()["error"]["code"] == "spotify_import_not_found"


def test_detail_existing_track_id_and_candidate_order(admin_client: TestClient) -> None:
    playlist = three_track_playlist()
    use_spotify(
        admin_client,
        FakeSpotifyClient({PLAYLIST_ID: playlist}),
    )
    settings = app_for(admin_client).state.settings
    with db_session(admin_client) as db:
        track = create_track(db, settings, "libtrack001", status="failed", with_file=False)
        track_id = track.id

    imp = create_link_import(admin_client)
    with db_session(admin_client) as db:
        row = db.scalar(
            select(SpotifyImportTrack).where(
                SpotifyImportTrack.import_id == imp["id"], SpotifyImportTrack.position == 0
            )
        )
        assert row is not None
        row.candidates = [
            candidate("libtrack001", 50),
            candidate("missingvid1", 90, source="link"),
        ]
        db.commit()

    response = admin_client.get(f"/api/spotify-imports/{imp['id']}")
    assert response.status_code == 200
    candidates = response.json()["tracks"][0]["candidates"]
    assert [item["youtube_id"] for item in candidates] == ["missingvid1", "libtrack001"]
    assert candidates[0]["existing_track_id"] is None
    assert candidates[0]["source"] == "link"
    assert candidates[1]["existing_track_id"] == track_id


def test_refresh_spotify_import(admin_client: TestClient) -> None:
    playlist = three_track_playlist()
    use_spotify(
        admin_client,
        FakeSpotifyClient({PLAYLIST_ID: playlist}),
    )
    imp_id = create_link_import(admin_client)["id"]

    with db_session(admin_client) as db:
        imp = db.get(SpotifyImport, imp_id)
        assert imp is not None
        imp.tracks[0].search_status = "done"
        imp.tracks[1].search_status = "failed"
        refresh_spotify_import(imp)
        assert imp.status == "searching"
        assert imp.total == 3
        assert imp.searched == 2
        imp.tracks[2].search_status = "done"
        refresh_spotify_import(imp)
        assert imp.status == "review"
        assert imp.searched == 3
        imp.status = "imported"
        imp.tracks[0].search_status = "pending"
        refresh_spotify_import(imp)
        assert imp.status == "imported"
        db.commit()


def test_delete_own_import_and_tracks(
    admin_client: TestClient, client_factory: Callable[[str], TestClient]
) -> None:
    playlist = three_track_playlist()
    use_spotify(
        admin_client,
        FakeSpotifyClient({PLAYLIST_ID: playlist}),
    )
    owner = client_factory("owner")
    imp_id = create_link_import(owner)["id"]

    denied = admin_client.delete(f"/api/spotify-imports/{imp_id}")
    assert denied.status_code == 404
    assert denied.json()["error"]["code"] == "spotify_import_not_found"

    deleted = owner.delete(f"/api/spotify-imports/{imp_id}")
    assert deleted.status_code == 204
    rest = owner.get(f"/api/spotify-imports/{imp_id}")
    assert rest.status_code == 404
    with db_session(owner) as db:
        assert db.get(SpotifyImport, imp_id) is None
        rows = db.scalars(select(SpotifyImportTrack).where(SpotifyImportTrack.import_id == imp_id)).all()
        assert rows == []
