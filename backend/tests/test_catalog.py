"""Catalog tests: normalization, get-or-create, the FTS index and orphan cleanup."""

from collections.abc import Iterator
from datetime import timedelta
from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from betterspotify.catalog import (
    delete_orphans,
    fts_query,
    fuzzy_distance,
    get_or_create_album,
    get_or_create_artist,
    levenshtein,
    normalize_name,
    reindex_tracks,
    remove_from_index,
    search_track_ids,
    search_track_ids_fuzzy,
)
from betterspotify.models import Album, Artist, Track, utcnow


@pytest.fixture
def db(client: TestClient) -> Iterator[Session]:
    app = cast(FastAPI, client.app)
    with app.state.sessionmaker() as session:
        yield session


def make_track(db: Session, youtube_id: str, title: str, artist: Artist, album: Album | None = None) -> Track:
    track = Track(
        youtube_id=youtube_id,
        title=title,
        artist=artist,
        album=album,
        status="ready",
        source_title=title,
        source_channel=artist.name,
        added_at=utcnow(),
    )
    db.add(track)
    db.flush()
    return track


def fts_count(db: Session) -> int:
    return db.scalar(text("SELECT count(*) FROM tracks_fts")) or 0


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("  Beyoncé ", "beyonce"),
        ("AC/DC", "ac dc"),
        ("Sigur Rós!!", "sigur ros"),
        ("---", ""),
    ],
)
def test_normalize_name(name: str, expected: str) -> None:
    assert normalize_name(name) == expected


def test_get_or_create_artist_matches_by_normalized_name(db: Session) -> None:
    first = get_or_create_artist(db, "Beyoncé")
    second = get_or_create_artist(db, "beyonce")
    assert second.id == first.id
    assert first.name == "Beyoncé"
    assert first.name_normalized == "beyonce"


def test_get_or_create_artist_rejects_blank_name(db: Session) -> None:
    with pytest.raises(ValueError):
        get_or_create_artist(db, "   ")


def test_albums_are_per_artist_and_merge_by_normalized_title(db: Session) -> None:
    beyonce = get_or_create_artist(db, "Beyoncé")
    other = get_or_create_artist(db, "Someone Else")
    first = get_or_create_album(db, beyonce, "Renaissance")
    same_artist = get_or_create_album(db, beyonce, "renaissance ")
    other_artist = get_or_create_album(db, other, "Renaissance")
    assert same_artist.id == first.id
    assert first.title == "Renaissance"
    assert other_artist.id != first.id


def test_album_year_is_filled_once_and_never_overwritten(db: Session) -> None:
    artist = get_or_create_artist(db, "Queen")
    album = get_or_create_album(db, artist, "A Night at the Opera")
    assert album.year is None
    refilled = get_or_create_album(db, artist, "a night at the opera", 1975)
    assert refilled.id == album.id
    assert refilled.year == 1975
    again = get_or_create_album(db, artist, "A Night at the Opera", 1986)
    assert again.year == 1975


def test_search_finds_track_by_artist_and_title(db: Session) -> None:
    beyonce = get_or_create_artist(db, "Beyoncé")
    album = get_or_create_album(db, beyonce, "Beyoncé")
    track = make_track(db, "halo", "Halo", beyonce, album)
    db.commit()
    reindex_tracks(db, [track.id])
    assert search_track_ids(db, 1, "beyo hal", 10) == [track.id]
    assert db.scalar(text("SELECT album FROM tracks_fts WHERE rowid = :id"), {"id": track.id}) == "Beyoncé"


def test_search_without_album_uses_empty_string(db: Session) -> None:
    artist = get_or_create_artist(db, "Daft Punk")
    track = make_track(db, "getlucky", "Get Lucky", artist)
    db.commit()
    reindex_tracks(db, [track.id])
    assert search_track_ids(db, 1, "get lucky", 10) == [track.id]
    assert db.scalar(text("SELECT album FROM tracks_fts WHERE rowid = :id"), {"id": track.id}) == ""


def test_search_with_syntax_characters_does_not_raise(db: Session) -> None:
    acdc = get_or_create_artist(db, "AC/DC")
    track = make_track(db, "tnt", "Thunderstruck", acdc)
    db.commit()
    reindex_tracks(db, [track.id])
    assert search_track_ids(db, 1, "AC/DC", 10) == [track.id]
    assert search_track_ids(db, 1, '"', 10) == []


def test_fts_query_quotes_and_prefixes() -> None:
    assert fts_query("") is None
    assert fts_query("  ---  ") is None
    assert fts_query("beyo hal") == '"beyo"* "hal"*'
    assert fts_query("AC/DC") == '"ac"* "dc"*'


def test_reindex_tracks_follows_renames_and_stays_duplicate_free(db: Session) -> None:
    artist = get_or_create_artist(db, "Queen")
    track = make_track(db, "bohemian", "Bohemian Rhapsody", artist)
    db.commit()
    reindex_tracks(db, [track.id])
    track.title = "Rhapsody"
    db.commit()
    reindex_tracks(db, [track.id])
    assert search_track_ids(db, 1, "bohemian", 10) == []
    assert search_track_ids(db, 1, "rhapsody", 10) == [track.id]
    reindex_tracks(db, [track.id])
    reindex_tracks(db, [track.id])
    assert fts_count(db) == 1


def test_reindex_tracks_skips_ids_that_no_longer_exist(db: Session) -> None:
    artist = get_or_create_artist(db, "Queen")
    track = make_track(db, "bohemian", "Bohemian Rhapsody", artist)
    db.commit()
    reindex_tracks(db, [track.id, 99999])
    assert fts_count(db) == 1


def test_levenshtein_and_fuzzy_distance() -> None:
    assert levenshtein("kitten", "sitting") == 3
    assert levenshtein("same", "same") == 0
    assert levenshtein("", "abc") == 3
    assert levenshtein("abc", "") == 3
    assert fuzzy_distance("Beyoncé", "beyonce") == 0
    assert fuzzy_distance("Radoihead", "Radiohead") == 1


def test_search_track_ids_fuzzy_orders_by_distance_then_newest(db: Session) -> None:
    artist = get_or_create_artist(db, "Somebody")
    base = utcnow()
    older = make_track(db, "older", "Radiohead", artist)
    older.added_at = base - timedelta(days=1)
    newer = make_track(db, "newer", "Radiohead", artist)
    newer.added_at = base
    exact = make_track(db, "exact", "Radoihead", artist)
    exact.added_at = base - timedelta(days=2)
    db.commit()

    assert search_track_ids_fuzzy(db, 1, "Radoihead", 10) == [exact.id, newer.id, older.id]
    assert search_track_ids_fuzzy(db, 1, "Radoihead", 10, exclude=[exact.id]) == [newer.id, older.id]
    assert search_track_ids_fuzzy(db, 1, "Radoihead", 1) == [exact.id]
    assert search_track_ids_fuzzy(db, 1, "", 10) == []


def test_search_track_ids_fuzzy_threshold_depends_on_query_length(db: Session) -> None:
    artist = get_or_create_artist(db, "Somebody")
    nine = make_track(db, "nine", "abcdefghi", artist)
    db.commit()

    assert search_track_ids_fuzzy(db, 1, "abcdxfghj", 10) == []
    assert search_track_ids_fuzzy(db, 1, "abcdxfghi", 10) == [nine.id]


def test_search_track_ids_fuzzy_allows_two_typos_from_ten_characters(db: Session) -> None:
    artist = get_or_create_artist(db, "Somebody")
    track = make_track(db, "ten", "abcdefghij", artist)
    db.commit()

    assert search_track_ids_fuzzy(db, 1, "abcdxfghiz", 10) == [track.id]


def test_remove_from_index_drops_the_row(db: Session) -> None:
    artist = get_or_create_artist(db, "Queen")
    track = make_track(db, "bohemian", "Bohemian Rhapsody", artist)
    db.commit()
    reindex_tracks(db, [track.id])
    remove_from_index(db, [track.id])
    assert fts_count(db) == 0
    assert search_track_ids(db, 1, "bohemian", 10) == []


def test_delete_orphans_removes_empty_artist_and_keeps_others(db: Session) -> None:
    solo = get_or_create_artist(db, "Solo Artist")
    keeping = get_or_create_artist(db, "Keeping Artist")
    album = get_or_create_album(db, solo, "Lonely Album")
    track = make_track(db, "t1", "One", solo, album)
    survivor = make_track(db, "t2", "Two", keeping)
    db.commit()
    reindex_tracks(db, [track.id, survivor.id])
    db.delete(track)
    db.commit()
    remove_from_index(db, [track.id])
    delete_orphans(db)
    db.commit()
    assert db.scalar(select(Album).where(Album.id == album.id)) is None
    assert db.scalar(select(Artist).where(Artist.id == solo.id)) is None
    assert db.scalar(select(Artist).where(Artist.id == keeping.id)) is not None
    assert search_track_ids(db, 1, "one", 10) == []
    assert search_track_ids(db, 1, "two", 10) == [survivor.id]
