"""Search API tests (task 026, SPEC §6.2, appendix B "Artists, albums, search")."""

from datetime import timedelta
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from betterspotify.models import Playlist
from tests.helpers import create_track, db_session


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def settings_for(client: TestClient) -> Any:
    return app_for(client).state.settings


def yid(n: int) -> str:
    return f"se{n:09d}"


def do_search(client: TestClient, q: str, **params: Any) -> dict[str, Any]:
    response = client.get("/api/search", params={"q": q, **params})
    assert response.status_code == 200
    return cast(dict[str, Any], response.json())


def create_playlist(
    client: TestClient,
    name: str,
    visibility: str = "private",
    description: str = "",
) -> dict[str, Any]:
    response = client.post(
        "/api/playlists",
        json={"name": name, "description": description, "visibility": visibility},
    )
    assert response.status_code == 201
    return cast(dict[str, Any], response.json())


def test_youtube_video_link(client_factory) -> None:
    alice = client_factory("alice")

    body = do_search(alice, "https://youtu.be/dQw4w9WgXcQ")

    assert body["youtube"] == {"kind": "video", "video_id": "dQw4w9WgXcQ", "playlist_id": None}
    assert body["tracks"] == []
    assert body["artists"] == []
    assert body["albums"] == []
    assert body["playlists"] == []


def test_youtube_playlist_link(client_factory) -> None:
    alice = client_factory("alice")

    body = do_search(alice, "https://www.youtube.com/playlist?list=PLtestplaylist01")

    assert body["youtube"] == {
        "kind": "playlist",
        "video_id": None,
        "playlist_id": "PLtestplaylist01",
    }
    assert body["tracks"] == []


def test_non_url_query_is_a_normal_search(client_factory) -> None:
    alice = client_factory("alice")

    body = do_search(alice, "not a url")

    assert body["youtube"] is None
    assert body["tracks"] == []


def test_track_and_artist_search(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        settings = settings_for(alice)
        create_track(db, settings, yid(1), title="Single Ladies", artist="Beyoncé")
        create_track(db, settings, yid(2), title="Halo", artist="Adele")

    beyonce = do_search(alice, "beyo")
    assert [artist["name"] for artist in beyonce["artists"]] == ["Beyoncé"]
    assert [track["title"] for track in beyonce["tracks"]] == ["Single Ladies"]

    halo = do_search(alice, "halo")
    assert [track["title"] for track in halo["tracks"]] == ["Halo"]
    assert halo["artists"] == []


def test_artist_prefix_matches_come_first(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        settings = settings_for(alice)
        create_track(db, settings, yid(1), title="Stayin Alive", artist="Bee Gees")
        create_track(db, settings, yid(2), title="Dancing Queen", artist="Abba Beats")

    body = do_search(alice, "be")

    assert [artist["name"] for artist in body["artists"]] == ["Bee Gees", "Abba Beats"]


def test_artist_without_tracks_is_not_listed(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        from betterspotify import catalog

        catalog.get_or_create_artist(db, "Beyonce Fan Club")
        db.commit()

    body = do_search(alice, "beyo")

    assert body["artists"] == []


def test_album_search(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        settings = settings_for(alice)
        create_track(db, settings, yid(1), title="Halo", artist="Adele", album="21")
        create_track(db, settings, yid(2), title="Someone Like You", artist="Adele", album="21")

    body = do_search(alice, "21")

    albums = body["albums"]
    assert len(albums) == 1
    assert albums[0]["title"] == "21"
    assert albums[0]["track_count"] == 2


def test_playlist_visibility_in_search(client_factory) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")

    create_playlist(alice, "Summer Hits", "shared")
    create_playlist(alice, "Summer Private", "private")
    create_playlist(alice, "Summer Collab", "collaborative")

    body = do_search(bob, "summer")
    names = {playlist["name"] for playlist in body["playlists"]}
    assert names == {"Summer Hits", "Summer Collab"}

    own = do_search(alice, "summer")
    own_names = {playlist["name"] for playlist in own["playlists"]}
    assert own_names == {"Summer Hits", "Summer Private", "Summer Collab"}


def test_like_wildcards_are_escaped(client_factory) -> None:
    alice = client_factory("alice")

    create_playlist(alice, "100% Hits")
    create_playlist(alice, "Rock Classics")
    create_playlist(alice, "A_B")
    create_playlist(alice, "AB")

    percent = do_search(alice, "100%")
    assert [playlist["name"] for playlist in percent["playlists"]] == ["100% Hits"]

    just_percent = do_search(alice, "%")
    assert [playlist["name"] for playlist in just_percent["playlists"]] == ["100% Hits"]

    underscore = do_search(alice, "a_b")
    assert [playlist["name"] for playlist in underscore["playlists"]] == ["A_B"]


def test_empty_query_returns_empty_result(client_factory) -> None:
    alice = client_factory("alice")
    create_playlist(alice, "Summer Hits", "shared")

    for q in ("", "   "):
        body = do_search(alice, q)
        assert body["youtube"] is None
        assert body["tracks"] == []
        assert body["artists"] == []
        assert body["albums"] == []
        assert body["playlists"] == []


def test_limit_applies_to_each_group(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        settings = settings_for(alice)
        for index in range(1, 4):
            create_track(
                db,
                settings,
                yid(index),
                title=f"Test Song {index}",
                artist=f"Test Artist {index}",
                album=f"Test Album {index}",
            )
    for index in range(1, 4):
        create_playlist(alice, f"Test Playlist {index}")

    body = do_search(alice, "test", limit=2)

    assert len(body["tracks"]) == 2
    assert len(body["artists"]) == 2
    assert len(body["albums"]) == 2
    assert len(body["playlists"]) == 2


def test_typo_query_finds_track_via_fuzzy_fallback(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        create_track(db, settings_for(alice), yid(1), title="Radiohead", artist="Some Artist")

    body = do_search(alice, "Radoihead")

    assert [track["title"] for track in body["tracks"]] == ["Radiohead"]


def test_primary_matches_come_before_fuzzy_and_stay_unique(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        settings = settings_for(alice)
        create_track(db, settings, yid(1), title="Radiohead", artist="Some Artist")
        create_track(db, settings, yid(2), title="Radoihead", artist="Some Artist")

    body = do_search(alice, "Radoihead")

    tracks = body["tracks"]
    assert [track["title"] for track in tracks] == ["Radoihead", "Radiohead"]
    assert len(tracks) == len({track["id"] for track in tracks})


def test_short_queries_skip_fuzzy_fallback(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        create_track(db, settings_for(alice), yid(1), title="AB", artist="Some Artist")

    assert do_search(alice, "ac")["tracks"] == []
    assert [track["title"] for track in do_search(alice, "abd")["tracks"]] == ["AB"]


def test_fuzzy_fallback_for_artists_albums_and_playlists(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        create_track(
            db,
            settings_for(alice),
            yid(1),
            title="Song",
            artist="Radiohead",
            album="OK Computer",
        )
    create_playlist(alice, "Kid A")

    assert [artist["name"] for artist in do_search(alice, "Radoihead")["artists"]] == ["Radiohead"]
    assert [album["title"] for album in do_search(alice, "OK Computar")["albums"]] == ["OK Computer"]
    assert [playlist["name"] for playlist in do_search(alice, "Kid B")["playlists"]] == ["Kid A"]


def test_fuzzy_fallback_respects_limit(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        settings = settings_for(alice)
        for index in range(1, 4):
            create_track(db, settings, yid(index), title="Radiohead", artist="Some Artist")

    body = do_search(alice, "Radoihead", limit=2)

    assert len(body["tracks"]) == 2


def test_invalid_limit(client_factory) -> None:
    alice = client_factory("alice")

    assert alice.get("/api/search", params={"q": "x", "limit": 0}).status_code == 422
    assert alice.get("/api/search", params={"q": "x", "limit": 51}).status_code == 422


def test_search_requires_auth(client) -> None:
    assert client.get("/api/search", params={"q": "x"}).status_code == 401


def test_playlists_are_ordered_by_updated_at_desc(client_factory) -> None:
    alice = client_factory("alice")
    older = create_playlist(alice, "Older Hits")
    newer = create_playlist(alice, "Newer Hits")
    with db_session(alice) as db:
        playlist = db.get(Playlist, older["id"])
        assert playlist is not None
        playlist.updated_at = playlist.updated_at - timedelta(days=1)
        db.commit()

    body = do_search(alice, "hits")

    assert [playlist["name"] for playlist in body["playlists"]] == ["Newer Hits", "Older Hits"]
    assert newer["id"] != older["id"]


def test_typo_in_one_word_across_title_and_artist(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        settings = settings_for(alice)
        create_track(db, settings, yid(1), title="Bohemian Rhapsody", artist="Queen", album="Opera")
        create_track(db, settings, yid(2), title="Yellow", artist="Coldplay", album="Parachutes")

    assert [track["title"] for track in do_search(alice, "quen bohemain")["tracks"]] == ["Bohemian Rhapsody"]
    assert [track["title"] for track in do_search(alice, "coldpaly")["tracks"]] == ["Yellow"]


def test_exact_hits_keep_short_words_strict(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        settings = settings_for(alice)
        create_track(db, settings, yid(1), title="Love", artist="Some Artist")
        create_track(db, settings, yid(2), title="Live", artist="Some Artist")

    assert [track["title"] for track in do_search(alice, "love")["tracks"]] == ["Love"]


def test_album_is_found_with_the_artist_but_not_by_the_artist_alone(client_factory) -> None:
    alice = client_factory("alice")
    with db_session(alice) as db:
        create_track(
            db, settings_for(alice), yid(1), title="Aerodynamic", artist="Daft Punk", album="Discovery"
        )

    assert [album["title"] for album in do_search(alice, "daft punk discovry")["albums"]] == ["Discovery"]
    assert do_search(alice, "daft punk")["albums"] == []
