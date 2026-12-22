"""Artists and albums API tests."""

from collections.abc import Callable, Iterator
from datetime import timedelta
from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from betterspotify import catalog
from betterspotify.events import Event
from betterspotify.models import Album, AlbumFavorite, Artist, Track, utcnow
from tests.helpers import create_track, create_user


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


@pytest.fixture
def db(client: TestClient) -> Iterator[Session]:
    with app_for(client).state.sessionmaker() as session:
        yield session


def yid(n: int) -> str:
    return f"aa{n:09d}"


class EventRecorder:
    def __init__(self) -> None:
        self.events: list[Event] = []

    def publish(self, event: Event) -> None:
        self.events.append(event)


def test_list_artists_and_sort(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    create_track(db, settings, yid(1), title="Z1", artist="zeta", with_file=False)
    create_track(db, settings, yid(2), title="Z2", artist="zeta", with_file=False)
    create_track(db, settings, yid(3), title="A1", artist="Alpha", with_file=False)
    catalog.get_or_create_artist(db, "No Tracks")
    db.commit()

    response = admin_client.get("/api/artists")

    assert response.status_code == 200
    body = response.json()
    assert [(artist["name"], artist["track_count"]) for artist in body] == [
        ("Alpha", 1),
        ("zeta", 2),
    ]

    sorted_response = admin_client.get("/api/artists?sort=track_count")
    assert sorted_response.status_code == 200
    assert [artist["name"] for artist in sorted_response.json()] == ["zeta", "Alpha"]


def test_artist_detail_tracks_duration_and_albums(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    now = utcnow()
    old_track = create_track(
        db,
        settings,
        yid(1),
        title="Old",
        artist="Solo",
        album="Early",
        with_file=False,
        added_at=now - timedelta(days=3),
    )
    old_track.duration_s = 100
    mid_track = create_track(
        db,
        settings,
        yid(2),
        title="Mid",
        artist="Solo",
        album="Late",
        status="pending",
        with_file=False,
        added_at=now - timedelta(days=2),
    )
    mid_track.duration_s = 200
    new_track = create_track(
        db,
        settings,
        yid(3),
        title="New",
        artist="Solo",
        album="No Year",
        with_file=False,
        added_at=now - timedelta(days=1),
    )
    new_track.duration_s = 50
    db.commit()
    # Give the albums years for ordering checks.
    early = db.scalar(select(Album).where(Album.title == "Early"))
    late = db.scalar(select(Album).where(Album.title == "Late"))
    assert early is not None and late is not None
    early.year = 1990
    late.year = 2020
    db.commit()
    artist = db.scalar(select(Artist).where(Artist.name == "Solo"))
    assert artist is not None

    response = admin_client.get(f"/api/artists/{artist.id}")

    assert response.status_code == 200
    body = response.json()
    assert body["track_count"] == 3
    assert [track["title"] for track in body["tracks"]] == ["Old", "Mid", "New"]
    assert body["duration_s"] == 150
    assert [album["title"] for album in body["albums"]] == ["Early", "Late", "No Year"]

    missing = admin_client.get("/api/artists/999999")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "artist_not_found"


def test_artist_detail_appears_on(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    create_track(db, settings, yid(1), title="Own", artist="Guest", album="Own Album", with_file=False)
    host = create_track(db, settings, yid(2), title="Host", artist="Host", album="Shared", with_file=False)
    create_track(db, settings, yid(3), title="Other", artist="Host", album="Alone", with_file=False)
    for number in (4, 5):
        feature = create_track(
            db, settings, yid(number), title=f"Feature {number}", artist="Guest", with_file=False
        )
        feature.album_id = host.album_id
    db.commit()
    guest = db.scalar(select(Artist).where(Artist.name == "Guest"))
    assert guest is not None

    body = admin_client.get(f"/api/artists/{guest.id}").json()
    assert [album["title"] for album in body["albums"]] == ["Own Album"]
    assert [
        (album["title"], album["artist"]["name"], album["track_count"]) for album in body["appears_on"]
    ] == [("Shared", "Host", 3)]

    host_body = admin_client.get(f"/api/artists/{host.artist_id}").json()
    assert host_body["appears_on"] == []


def test_album_cover_uses_first_ready_cover_track(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    now = utcnow()
    create_track(
        db,
        settings,
        "coverless01",
        title="No cover",
        artist="Artist",
        album="Album",
        with_file=False,
        added_at=now - timedelta(hours=2),
    )
    with_cover = create_track(
        db,
        settings,
        "withcover01",
        title="Cover",
        artist="Artist",
        album="Album",
        with_file=True,
        added_at=now - timedelta(hours=1),
    )

    albums = admin_client.get("/api/albums").json()

    assert len(albums) == 1
    assert albums[0]["title"] == "Album"
    assert albums[0]["track_count"] == 2
    assert albums[0]["cover_youtube_id"] == with_cover.youtube_id


def test_rename_artist_own_normalized_name_and_conflict(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, yid(1), title="Halo", artist="beyonce", with_file=False)
    other = create_track(db, settings, yid(2), title="Hello", artist="Adele", with_file=False)
    beyonce = db.scalar(select(Artist).where(Artist.name == "beyonce"))
    adele = db.scalar(select(Artist).where(Artist.name == "Adele"))
    assert beyonce is not None and adele is not None

    own = admin_client.patch(f"/api/artists/{beyonce.id}", json={"name": "Beyoncé"})
    assert own.status_code == 200
    assert own.json()["name"] == "Beyoncé"
    db.expire_all()
    renamed = db.get(Artist, beyonce.id)
    assert renamed is not None
    assert renamed.name == "Beyoncé"
    assert renamed.name_normalized == "beyonce"

    conflict = admin_client.patch(f"/api/artists/{beyonce.id}", json={"name": "ADELE"})
    assert conflict.status_code == 409
    error = conflict.json()["error"]
    assert error["code"] == "artist_exists"
    assert error["other_id"] == adele.id
    assert track.id in catalog.search_track_ids(db, 1, "Beyoncé", 10)
    assert other.id in catalog.search_track_ids(db, 1, "Adele", 10)


def test_merge_artists_moves_albums_tracks_events_and_reindexes(
    admin_client: TestClient, db: Session
) -> None:
    settings = app_for(admin_client).state.settings
    source_tracks = [
        create_track(
            db,
            settings,
            yid(1),
            title="Come Together",
            artist="The Beatles",
            album="Abbey Road",
            with_file=False,
        ),
        create_track(
            db, settings, yid(2), title="Something", artist="The Beatles", album="Abbey Road", with_file=False
        ),
        create_track(
            db, settings, yid(3), title="Help", artist="The Beatles", album="Help!", with_file=False
        ),
    ]
    target_track = create_track(
        db, settings, yid(4), title="Yesterday", artist="Beatles", album="abbey road", with_file=False
    )
    source = db.scalar(select(Artist).where(Artist.name == "The Beatles"))
    target = db.scalar(select(Artist).where(Artist.name == "Beatles"))
    assert source is not None and target is not None
    source_abbey = db.scalar(select(Album).where(Album.artist_id == source.id, Album.title == "Abbey Road"))
    source_help = db.scalar(select(Album).where(Album.artist_id == source.id, Album.title == "Help!"))
    target_abbey = db.scalar(select(Album).where(Album.artist_id == target.id, Album.title == "abbey road"))
    assert source_abbey is not None and source_help is not None and target_abbey is not None
    source_abbey.year = 1969
    db.commit()
    source_id = source.id
    target_id = target.id
    source_abbey_id = source_abbey.id
    source_help_id = source_help.id
    target_abbey_id = target_abbey.id
    moved_ids = [track.id for track in source_tracks]
    recorder = EventRecorder()
    app_for(admin_client).state.events = recorder

    response = admin_client.post(f"/api/artists/{source_id}/merge", json={"into_id": target_id})

    assert response.status_code == 200
    body = response.json()
    assert body["id"] == target_id
    assert body["name"] == "Beatles"
    assert body["track_count"] == 4
    db.expire_all()
    assert db.get(Artist, source_id) is None
    assert db.get(Album, source_abbey_id) is None
    assert db.get(Album, source_help_id) is not None
    merged_abbey = db.get(Album, target_abbey_id)
    assert merged_abbey is not None
    assert merged_abbey.title == "abbey road"
    assert merged_abbey.year == 1969
    albums = {album["id"]: album for album in admin_client.get(f"/api/artists/{target_id}").json()["albums"]}
    assert set(albums) == {target_abbey_id, source_help_id}
    assert albums[target_abbey_id]["title"] == "abbey road"
    assert albums[target_abbey_id]["track_count"] == 3
    assert albums[source_help_id]["title"] == "Help!"
    assert albums[source_help_id]["track_count"] == 1
    assert db.scalar(select(func.count(Track.id)).where(Track.artist_id == target_id)) == 4
    fts_ids = set(catalog.search_track_ids(db, 1, "Beatles", 10))
    assert {target_track.id, *moved_ids}.issubset(fts_ids)
    assert not set(moved_ids) & set(catalog.search_track_ids(db, 1, "The", 10))
    assert sorted(moved_ids) == sorted(event.data["id"] for event in recorder.events if event.type == "track")
    assert all(event.data["status"] == "ready" for event in recorder.events)


def test_merge_errors(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    create_track(db, settings, yid(1), artist="Solo", with_file=False)
    solo = db.scalar(select(Artist).where(Artist.name == "Solo"))
    assert solo is not None

    self_merge = admin_client.post(f"/api/artists/{solo.id}/merge", json={"into_id": solo.id})
    assert self_merge.status_code == 400
    assert self_merge.json()["error"]["code"] == "merge_into_self"

    unknown = admin_client.post(f"/api/artists/{solo.id}/merge", json={"into_id": 999999})
    assert unknown.status_code == 404
    assert unknown.json()["error"]["code"] == "artist_not_found"


def test_albums_list_sort_and_detail(admin_client: TestClient, db: Session) -> None:
    settings = app_for(admin_client).state.settings
    now = utcnow()
    early = create_track(
        db,
        settings,
        yid(1),
        title="Early song",
        artist="Alice",
        album="Early",
        with_file=False,
        added_at=now - timedelta(days=2),
    )
    early.duration_s = 70
    late = create_track(
        db,
        settings,
        yid(2),
        title="Late song",
        artist="Bob",
        album="Late",
        with_file=False,
        added_at=now - timedelta(days=1),
    )
    late.duration_s = 30
    pending = create_track(
        db,
        settings,
        yid(3),
        title="Pending song",
        artist="Bob",
        album="Late",
        status="pending",
        with_file=False,
        added_at=now,
    )
    pending.duration_s = 500
    db.commit()
    early_album = db.scalar(select(Album).where(Album.title == "Early"))
    late_album = db.scalar(select(Album).where(Album.title == "Late"))
    assert early_album is not None and late_album is not None
    early_album.year = 2001
    late_album.year = 1999
    db.commit()
    early_album_id = early_album.id
    late_album_id = late_album.id

    by_year = admin_client.get("/api/albums?sort=year")
    assert by_year.status_code == 200
    assert [album["title"] for album in by_year.json()] == ["Late", "Early"]

    by_artist = admin_client.get("/api/albums?sort=artist")
    assert by_artist.status_code == 200
    assert [album["title"] for album in by_artist.json()] == ["Early", "Late"]

    detail = admin_client.get(f"/api/albums/{late_album_id}")
    assert detail.status_code == 200
    body = detail.json()
    assert body["title"] == "Late"
    assert body["year"] == 1999
    assert body["artist"]["name"] == "Bob"
    assert body["track_count"] == 2
    assert [track["title"] for track in body["tracks"]] == ["Late song", "Pending song"]
    assert body["duration_s"] == 30
    assert body["cover_youtube_id"] is None

    missing = admin_client.get("/api/albums/999999")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "album_not_found"
    assert admin_client.get(f"/api/albums/{early_album_id}").status_code == 200


def test_album_favorites_are_per_user(
    admin_client: TestClient, client_factory: Callable[..., TestClient], db: Session
) -> None:
    settings = app_for(admin_client).state.settings
    track = create_track(db, settings, yid(1), album="Rio", artist="Duran Duran", with_file=False)
    album_id = track.album_id
    alice = client_factory("alice")
    recorder = EventRecorder()
    app_for(admin_client).state.events = recorder

    def seen(client: TestClient) -> list[bool]:
        return [
            client.get("/api/albums").json()[0]["favorite"],
            client.get(f"/api/albums/{album_id}").json()["favorite"],
            client.get(f"/api/artists/{track.artist_id}").json()["albums"][0]["favorite"],
            client.get("/api/search?q=rio").json()["albums"][0]["favorite"],
        ]

    assert seen(alice) == [False] * 4
    assert alice.put(f"/api/albums/{album_id}/favorite").status_code == 204
    assert alice.put(f"/api/albums/{album_id}/favorite").status_code == 204
    assert seen(alice) == [True] * 4
    assert seen(admin_client) == [False] * 4
    assert alice.delete(f"/api/albums/{album_id}/favorite").status_code == 204
    assert alice.delete(f"/api/albums/{album_id}/favorite").status_code == 204
    assert seen(alice) == [False] * 4
    assert [(event.data["topic"], event.private) for event in recorder.events] == [("library", True)] * 2
    missing = alice.put("/api/albums/999/favorite")
    assert (missing.status_code, missing.json()["error"]["code"]) == (404, "album_not_found")


def test_favorites_follow_an_album_into_the_merged_one(db: Session) -> None:
    alice, bob = create_user(db, "alice"), create_user(db, "bob")
    source, target = (
        catalog.get_or_create_artist(db, "Beatles"),
        catalog.get_or_create_artist(db, "The Beatles"),
    )
    old, kept = (
        catalog.get_or_create_album(db, source, "Help"),
        catalog.get_or_create_album(db, target, "Help"),
    )
    db.flush()
    for user, album in ((alice, old), (alice, kept), (bob, old)):
        db.add(AlbumFavorite(user_id=user.id, album_id=album.id, created_at=utcnow()))
    db.flush()
    catalog.merge_artists(db, source, target)
    db.commit()
    rows = db.execute(select(AlbumFavorite.user_id, AlbumFavorite.album_id).order_by(AlbumFavorite.user_id))
    assert [tuple(row) for row in rows] == [(alice.id, kept.id), (bob.id, kept.id)]
