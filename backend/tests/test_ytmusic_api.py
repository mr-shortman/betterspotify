"""YouTube Music endpoints and imports."""

import asyncio
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from homejam.config import Settings
from homejam.models import ImportJobItem, Playlist, Track
from homejam.ytmusic import (
    ReleaseKind,
    YtmAlbum,
    YtmArtist,
    YtmArtistRef,
    YtmRelease,
    YtmSearchResult,
    YtmTrack,
    YtMusicError,
)
from homejam.ytmusic_import import plan_tracks
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, create_user, db_session

ARTIST_ID = "UCRr1xG_2WIDs18a6cIiCxeA"


class FakeYtMusic:
    def __init__(self, *albums: YtmAlbum, name: str = "Daft Punk") -> None:
        self.albums = {album.release.browse_id: album for album in albums}
        self.name = name
        self.error: YtMusicError | None = None
        self.missing_tracks: set[str] = set()

    def search(self, query: str) -> YtmSearchResult:
        self._check()
        albums = tuple(self.albums.values())
        return YtmSearchResult(
            songs=tuple(track for album in albums for track in album.tracks),
            albums=tuple(album.release for album in albums),
            artists=(YtmArtistRef(ARTIST_ID, self.name, None),),
        )

    def search_songs(self, query: str) -> tuple[YtmTrack, ...]:
        return self.search(query).songs

    def album(self, browse_id: str) -> YtmAlbum:
        self._check()
        if browse_id not in self.albums:
            raise YtMusicError("ytmusic_not_found", "unknown")
        return self.albums[browse_id]

    def release_tracks(self, release: YtmRelease) -> tuple[YtmTrack, ...]:
        if release.browse_id in self.missing_tracks:
            raise YtMusicError("ytmusic_not_found", "gone")
        return self.album(release.browse_id).tracks

    def artist(self, channel_id: str) -> YtmArtist:
        self._check()
        releases = tuple(album.release for album in self.albums.values())
        return YtmArtist(channel_id, self.name, releases, truncated=False)

    def _check(self) -> None:
        if self.error is not None:
            raise self.error


def vid(n: int) -> str:
    return f"ytm{n:08d}"


def album_id(n: int) -> str:
    return f"MPREb_{n:011d}"


def song(n: int | None, title: str, duration_s: int | None = 200, *artists: str) -> YtmTrack:
    return YtmTrack(
        youtube_id=vid(n) if n is not None else None,
        title=title,
        artists=artists or ("Daft Punk",),
        album=None,
        duration_s=duration_s,
        thumbnail_url=None,
    )


def release(
    n: int,
    title: str,
    *tracks: YtmTrack,
    kind: ReleaseKind = "album",
    year: int | None = 2001,
    artists: tuple[str, ...] = ("Daft Punk",),
) -> YtmAlbum:
    return YtmAlbum(
        release=YtmRelease(
            browse_id=album_id(n),
            playlist_id=f"OLAK5uy_{n}",
            title=title,
            artists=artists,
            kind=kind,
            year=year,
            thumbnail_url=None,
        ),
        tracks=tracks,
    )


def use_music(client: TestClient, *albums: YtmAlbum) -> FakeYtMusic:
    fake = FakeYtMusic(*albums)
    cast(FastAPI, client.app).state.ytmusic = fake
    return fake


def import_album(client: TestClient, n: int) -> dict[str, Any]:
    response = client.post(f"/api/ytmusic/albums/{album_id(n)}/import")
    assert response.status_code == 201, response.text
    return cast(dict[str, Any], response.json())


def import_artist(client: TestClient, *numbers: int) -> dict[str, Any]:
    response = client.post(
        f"/api/ytmusic/artists/{ARTIST_ID}/import", json={"album_ids": [album_id(n) for n in numbers]}
    )
    assert response.status_code == 201, response.text
    return cast(dict[str, Any], response.json())


def library_album(client: TestClient, title: str) -> dict[str, Any]:
    [album] = [album for album in client.get("/api/albums").json() if album["title"] == title]
    return cast(dict[str, Any], client.get(f"/api/albums/{album['id']}").json())


def planned(*albums: YtmAlbum) -> list[tuple[str, str, int]]:
    return [(entry.release.title, entry.track.title, entry.number) for entry in plan_tracks(albums)]


def test_all_endpoints_need_a_login(client: TestClient) -> None:
    assert client.get("/api/ytmusic/search?q=x").status_code == 401
    assert client.get(f"/api/ytmusic/albums/{album_id(1)}").status_code == 401
    assert client.get(f"/api/ytmusic/artists/{ARTIST_ID}").status_code == 401
    assert client.post(f"/api/ytmusic/albums/{album_id(1)}/import").status_code == 401
    body = {"album_ids": [album_id(1)]}
    assert client.post(f"/api/ytmusic/artists/{ARTIST_ID}/import", json=body).status_code == 401


def test_search_marks_library_tracks(admin_client: TestClient, settings: Settings) -> None:
    use_music(admin_client, release(1, "Discovery", song(1, "One More Time"), song(2, "Aerodynamic")))
    with db_session(admin_client) as db:
        track_id = create_track(db, settings, vid(2), with_file=False).id
    body = admin_client.get("/api/ytmusic/search?q=daft").json()
    assert [item["existing_track_id"] for item in body["songs"]] == [None, track_id]
    assert body["albums"][0]["browse_id"] == album_id(1)
    assert body["songs"][0]["artist_ids"] == body["albums"][0]["artist_ids"] == [None]
    assert body["artists"] == [{"channel_id": ARTIST_ID, "name": "Daft Punk", "thumbnail_url": None}]


def test_empty_search_asks_nobody(admin_client: TestClient) -> None:
    use_music(admin_client).error = YtMusicError("ytmusic_unavailable", "must not be called")
    response = admin_client.get("/api/ytmusic/search?q=%20")
    assert response.json() == {"songs": [], "albums": [], "artists": []}


def test_errors_have_their_codes(admin_client: TestClient) -> None:
    fake = use_music(admin_client)
    for path in (f"albums/{album_id(9)}", "albums/nonsense", "artists/nonsense"):
        response = admin_client.get(f"/api/ytmusic/{path}")
        assert (response.status_code, response.json()["error"]["code"]) == (404, "ytmusic_not_found")
    fake.error = YtMusicError("ytmusic_unavailable", "HTTP 503")
    for path in ("search?q=x", f"albums/{album_id(1)}", f"artists/{ARTIST_ID}"):
        response = admin_client.get(f"/api/ytmusic/{path}")
        assert (response.status_code, response.json()["error"]["code"]) == (502, "ytmusic_unavailable")
    fake.error = YtMusicError("ytmusic_rate_limited", "HTTP 429")
    response = admin_client.get("/api/ytmusic/search?q=x")
    assert (response.status_code, response.json()["error"]["code"]) == (503, "ytmusic_rate_limited")


def test_album_import_creates_tracks_without_a_playlist(admin_client: TestClient) -> None:
    use_music(
        admin_client,
        release(
            1, "Discovery", song(1, "One More Time", 320), song(None, "Gone"), song(2, "Aerodynamic", 212)
        ),
    )
    job = import_album(admin_client, 1)
    assert job["title"] == "Daft Punk - Discovery"
    assert job["type"] == "playlist"
    assert job["playlist_id"] is None
    assert [(item["title"], item["status"]) for item in job["items"]] == [
        ("One More Time", "queued"),
        ("Gone", "skipped"),
        ("Aerodynamic", "queued"),
    ]
    album = library_album(admin_client, "Discovery")
    assert album["year"] == 2001
    assert [track["title"] for track in album["tracks"]] == ["One More Time", "Aerodynamic"]
    assert album["tracks"][0]["duration_s"] == 320
    with db_session(admin_client) as db:
        assert db.scalars(select(Playlist)).all() == []


def test_imported_album_is_downloaded_and_keeps_its_metadata(admin_client: TestClient) -> None:
    use_music(admin_client, release(1, "Discovery", song(1, "One More Time")))
    downloader = FakeDownloader()
    downloader.videos[vid(1)] = fake_video(vid(1), title="Other title", channel="Other")
    app = cast(FastAPI, admin_client.app)
    app.state.downloader = downloader
    import_album(admin_client, 1)
    asyncio.run(app.state.worker.run_until_idle())
    [track] = library_album(admin_client, "Discovery")["tracks"]
    assert (track["status"], track["title"], track["artist"]["name"]) == (
        "ready",
        "One More Time",
        "Daft Punk",
    )


def test_album_import_reuses_and_completes_library_tracks(
    admin_client: TestClient, settings: Settings
) -> None:
    """A song imported earlier joins the album at its place; a failed one is tried again."""
    use_music(
        admin_client,
        release(1, "Discovery", song(1, "One More Time"), song(2, "Aerodynamic"), song(3, "Digital Love")),
    )
    with db_session(admin_client) as db:
        create_track(db, settings, vid(2), title="My title", artist="Daft Punk", with_file=False)
        create_track(
            db, settings, vid(3), artist="Daft Punk", album="Best of", status="failed", with_file=False
        )
    job = import_album(admin_client, 1)
    assert [item["status"] for item in job["items"]] == ["queued", "reused", "queued"]
    album = library_album(admin_client, "Discovery")
    assert [track["title"] for track in album["tracks"]] == ["One More Time", "My title"]
    assert library_album(admin_client, "Best of")["tracks"][0]["status"] == "pending"
    found = admin_client.get("/api/tracks?query=discovery").json()["items"]
    assert len(found) == 2


def test_importing_twice_changes_nothing(admin_client: TestClient) -> None:
    use_music(admin_client, release(1, "Discovery", song(1, "One More Time"), song(2, "Aerodynamic")))
    import_album(admin_client, 1)
    second = import_album(admin_client, 1)
    assert second["status"] == "done"
    assert [item["status"] for item in second["items"]] == ["reused", "reused"]
    assert len(library_album(admin_client, "Discovery")["tracks"]) == 2


def test_compilation_stays_one_album(admin_client: TestClient) -> None:
    use_music(
        admin_client,
        release(
            1,
            "Hits",
            song(1, "A", 100, "Anna"),
            song(2, "B", 100, "Ben", "Anna"),
            artists=("Various Artists",),
        ),
    )
    import_album(admin_client, 1)
    album = library_album(admin_client, "Hits")
    assert album["artist"]["name"] == "Various Artists"
    assert [track["artist"]["name"] for track in album["tracks"]] == ["Anna", "Ben"]


def test_symbol_only_titles_stay_apart(admin_client: TestClient) -> None:
    use_music(
        admin_client,
        release(1, "÷", song(1, "Perfect"), artists=("!!!",)),
        release(2, "+", song(2, "Drunk"), artists=("!!!",)),
    )
    import_album(admin_client, 1)
    import_album(admin_client, 2)
    assert [track["title"] for track in library_album(admin_client, "÷")["tracks"]] == ["Perfect"]
    assert [track["title"] for track in library_album(admin_client, "+")["tracks"]] == ["Drunk"]


def test_album_without_available_tracks_is_refused(admin_client: TestClient) -> None:
    use_music(admin_client, release(1, "Gone", song(None, "A")))
    response = admin_client.post(f"/api/ytmusic/albums/{album_id(1)}/import")
    assert (response.status_code, response.json()["error"]["code"]) == (422, "empty_playlist")
    assert admin_client.get("/api/import/jobs").json() == []


def test_artist_import_is_one_job_of_the_chosen_releases(admin_client: TestClient) -> None:
    fake = use_music(
        admin_client,
        release(1, "One More Time", song(10, "One More Time", 321), song(11, "Edit", 90), kind="single"),
        release(2, "Discovery", song(1, "One More Time", 320), song(2, "Aerodynamic", 212)),
        release(3, "Homework", song(3, "Da Funk")),
        release(4, "Lost", song(4, "Lost")),
    )
    fake.missing_tracks.add(album_id(4))
    job = import_artist(admin_client, 1, 2, 4)
    assert job["title"] == "Daft Punk"
    assert job["url"] == f"https://music.youtube.com/channel/{ARTIST_ID}"
    assert [item["title"] for item in job["items"]] == ["One More Time", "Aerodynamic", "Edit"]
    assert {album["title"] for album in admin_client.get("/api/albums").json()} == {
        "Discovery",
        "One More Time",
    }


def test_artist_import_checks_the_releases(admin_client: TestClient) -> None:
    use_music(admin_client, release(1, "Discovery", song(1, "One More Time")))
    path = f"/api/ytmusic/artists/{ARTIST_ID}/import"
    assert admin_client.post(path, json={"album_ids": []}).status_code == 422
    too_many = [album_id(n) for n in range(201)]
    assert admin_client.post(path, json={"album_ids": too_many}).status_code == 422
    unknown = admin_client.post(path, json={"album_ids": [album_id(7)]})
    assert (unknown.status_code, unknown.json()["error"]["code"]) == (404, "ytmusic_not_found")


def test_plan_skips_single_songs_only_with_the_same_length() -> None:
    assert planned(
        release(1, "Single", song(1, "Around the World (Remastered)", 429), kind="single"),
        release(2, "Radio", song(2, "Around the World", 240), kind="single"),
        release(3, "Unknown", song(3, "Around the World", None), kind="single"),
        release(4, "Homework", song(4, "Around the World", 430)),
    ) == [
        ("Homework", "Around the World", 1),
        ("Radio", "Around the World", 1),
        ("Unknown", "Around the World", 1),
    ]


def test_plan_keeps_albums_and_eps_complete() -> None:
    same = [song(1, "Alive"), song(2, "Alive"), song(3, "Alive")]
    assert planned(
        release(1, "EP", same[0], kind="ep"),
        release(2, "Homework", same[1]),
        release(3, "Alive 1997", same[2]),
    ) == [("Homework", "Alive", 1), ("Alive 1997", "Alive", 1), ("EP", "Alive", 1)]


def test_plan_joins_editions_and_separates_singles_with_the_same_title() -> None:
    assert planned(
        release(1, "Human After All", song(1, "Remix", 300), kind="single"),
        release(2, "Human After All", song(2, "Human After All", 320), song(3, "Emotion", 410)),
        release(3, "Human after all", song(4, "Emotion", 411), song(5, "Bonus", 100)),
    ) == [
        ("Human After All", "Human After All", 1),
        ("Human After All", "Emotion", 2),
        ("Human after all", "Bonus", 4),
        ("Human After All (Single)", "Remix", 1),
    ]


def test_single_songs_are_downloaded_before_large_imports(admin_client: TestClient) -> None:
    use_music(admin_client, release(1, "Discovery", song(1, "One More Time"), song(2, "Aerodynamic")))
    app = cast(FastAPI, admin_client.app)
    downloader = FakeDownloader()
    downloader.videos["dQw4w9WgXcQ"] = fake_video("dQw4w9WgXcQ")
    app.state.downloader = downloader
    import_album(admin_client, 1)
    single = admin_client.post(
        "/api/import", json={"url": "https://music.youtube.com/watch?v=dQw4w9WgXcQ", "mode": "video"}
    )
    assert single.status_code == 201
    claimed = [app.state.worker.claim_next() for _ in range(3)]
    with db_session(admin_client) as db:
        titles = [db.get_one(ImportJobItem, item_id).youtube_id for item_id in claimed]
    assert titles == ["dQw4w9WgXcQ", vid(1), vid(2)]


@pytest.mark.parametrize(("patch", "number"), [({"title": "New"}, 1), ({"album": "Other"}, None)])
def test_track_number_belongs_to_the_album(
    admin_client: TestClient, patch: dict[str, str], number: int | None
) -> None:
    use_music(admin_client, release(1, "Discovery", song(1, "One More Time")))
    track_id = import_album(admin_client, 1)["items"][0]["track_id"]
    assert admin_client.patch(f"/api/tracks/{track_id}", json=patch).status_code == 200
    with db_session(admin_client) as db:
        assert db.get_one(Track, track_id).track_number == number


def artist_state(client: TestClient) -> dict[str, str | None]:
    """Title of every release and what the library has of it."""
    releases = client.get(f"/api/ytmusic/artists/{ARTIST_ID}").json()["releases"]
    return {item["title"]: item["imported"] for item in releases}


def test_artist_shows_what_is_imported(admin_client: TestClient) -> None:
    use_music(
        admin_client,
        release(
            1, "Discovery", song(1, "One More Time", 320), song(2, "Aerodynamic", 212), song(None, "Gone")
        ),
        release(2, "One More Time", song(10, "One More Time", 321), kind="single"),
        release(3, "Homework", song(3, "Da Funk")),
        release(4, "Aerodynamic", song(11, "Aerodynamic", 212), song(12, "Remix", 400), kind="single"),
    )
    assert set(artist_state(admin_client).values()) == {None}
    import_artist(admin_client, 1, 2)
    # The import left out the first single, because its song is on the album. The other one is looked up.
    artist_state(admin_client)
    assert artist_state(admin_client) == {
        "Discovery": "all",
        "One More Time": "all",
        "Homework": None,
        "Aerodynamic": "some",
    }
    job = import_artist(admin_client, 3, 4)
    assert [item["title"] for item in job["items"]] == ["Da Funk", "Remix"]
    assert set(artist_state(admin_client).values()) == {"all"}


def test_imports_from_before_are_looked_up(admin_client: TestClient, settings: Settings) -> None:
    fake = use_music(
        admin_client,
        release(1, "Discovery", song(1, "One More Time"), song(2, "Aerodynamic")),
        release(2, "Homework", song(3, "Da Funk")),
        release(3, "Alive", song(4, "Alive"), kind="single"),
    )
    with db_session(admin_client) as db:
        for number, album in ((1, "Discovery"), (3, "Homework"), (4, "Alive (Single)")):
            create_track(db, settings, vid(number), artist="Daft Punk", album=album, with_file=False)
    # The answer does not wait for the lookup, which here runs directly after it.
    assert set(artist_state(admin_client).values()) == {None}
    assert artist_state(admin_client) == {"Discovery": "some", "Homework": "all", "Alive": "all"}
    fake.release_tracks = lambda release: pytest.fail("is known")  # type: ignore[method-assign]
    artist_state(admin_client)


def test_failed_and_private_songs_of_others_are_not_imported(
    admin_client: TestClient, settings: Settings
) -> None:
    use_music(
        admin_client,
        release(1, "Discovery", song(1, "One More Time")),
        release(2, "Homework", song(2, "Da Funk")),
    )
    for number in (1, 2):
        admin_client.get(f"/api/ytmusic/albums/{album_id(number)}")
    with db_session(admin_client) as db:
        other = create_user(db, "other", "password-of-other")
        create_track(db, settings, vid(1), artist="Daft Punk", status="failed", with_file=False)
        track = create_track(db, settings, vid(2), artist="Daft Punk", with_file=False)
        track.private_to = other.id
        db.commit()
    assert artist_state(admin_client) == {"Discovery": None, "Homework": None}


def test_a_failed_lookup_does_not_break_the_page(admin_client: TestClient, settings: Settings) -> None:
    fake = use_music(admin_client, release(1, "Discovery", song(1, "One More Time")))
    with db_session(admin_client) as db:
        create_track(db, settings, vid(1), artist="Daft Punk", album="Discovery", with_file=False)

    def blocked(release: YtmRelease) -> tuple[YtmTrack, ...]:
        raise YtMusicError("ytmusic_rate_limited", "HTTP 429")

    fake.release_tracks = blocked  # type: ignore[method-assign]
    assert artist_state(admin_client) == {"Discovery": None}
    del fake.release_tracks
    artist_state(admin_client)
    assert artist_state(admin_client) == {"Discovery": "all"}
