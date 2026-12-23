"""`A feat. B` is the artist A; the title names B."""

from pathlib import Path

import pytest
from alembic import command
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from betterspotify.db import make_engine
from betterspotify.metadata import extract_metadata, split_guests, title_with_guests
from betterspotify.migrate import alembic_config
from betterspotify.models import Artist
from tests.helpers import create_track, db_session

NOW = "2026-12-23 10:00:00.000000"


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("Alligatoah feat. Bausa", ("Alligatoah", "Bausa")),
        ("Alligatoah ft. Fred Durst", ("Alligatoah", "Fred Durst")),
        ("Akon (Feat. Styles P)", ("Akon", "Styles P")),
        ("Akon [featuring Eminem]", ("Akon", "Eminem")),
        ("Fatoni & Dexter feat. Kryptik Joe", ("Fatoni & Dexter", "Kryptik Joe")),
        ("Shuko feat. CL Smooth & 20syl (Of C2c)", ("Shuko", "CL Smooth & 20syl (Of C2c)")),
        ("A, feat.B", ("A", "B")),
        ("Celo & Abdi", ("Celo & Abdi", None)),
        ("Dahabflex x Ikarus", ("Dahabflex x Ikarus", None)),
        ("Little Feat", ("Little Feat", None)),
        ("Little Feat & Friends", ("Little Feat & Friends", None)),
        ("Defeat Me", ("Defeat Me", None)),
        ("Soft Cell", ("Soft Cell", None)),
        ("feat. Nobody", ("feat. Nobody", None)),
        ("!!! feat. ???", ("!!! feat. ???", None)),
    ],
)
def test_split_guests(name: str, expected: tuple[str, str | None]) -> None:
    assert split_guests(name) == expected


@pytest.mark.parametrize(
    ("title", "artist", "expected"),
    [
        ("Smack That", "Akon (Feat. Eminem)", "Smack That (feat. Eminem)"),
        ("Konsum (feat. Tua) (Instrumental)", "Disarstar feat. Tua", "Konsum (feat. Tua) (Instrumental)"),
        ("Song (ft. A & B)", "X feat. A, B", "Song (ft. A & B)"),
        ("Song", "Akon", "Song"),
    ],
)
def test_title_with_guests(title: str, artist: str, expected: str) -> None:
    assert title_with_guests(title, artist) == expected


def test_video_title_with_a_guest() -> None:
    metadata = extract_metadata({"title": "Akon ft. Eminem - Smack That (Official Video)", "channel": "x"})
    assert (metadata.artist, metadata.title) == ("Akon", "Smack That (feat. Eminem)")


def test_edited_artist_with_a_guest(admin_client: TestClient) -> None:
    with db_session(admin_client) as db:
        settings = admin_client.app.state.settings  # type: ignore[attr-defined]
        track_id = create_track(db, settings, "aa000000001", title="Song", artist="Akon", with_file=False).id

    out = admin_client.patch(f"/api/tracks/{track_id}", json={"artist": "Akon feat. Eminem"}).json()

    assert (out["artist"]["name"], out["title"]) == ("Akon", "Song (feat. Eminem)")
    with db_session(admin_client) as db:
        assert [artist.name for artist in db.query(Artist)] == ["Akon"]


def _run(engine: Engine, *statements: str) -> None:
    with engine.begin() as db:
        for statement in statements:
            db.execute(text(statement), {"now": NOW})


def test_migration_moves_tracks_and_albums(tmp_path: Path) -> None:
    engine = make_engine(tmp_path / "test.db")
    config = alembic_config(engine)
    command.upgrade(config, "0018")
    track = (
        "INSERT INTO tracks (id, youtube_id, title, artist_id, album_id, status, source_title, "
        "source_channel, added_at) VALUES "
    )
    _run(
        engine,
        "INSERT INTO users (id, username, password_hash, role, created_at) "
        "VALUES (1, 'a', 'x', 'user', :now)",
        "INSERT INTO artists (id, name, name_normalized) VALUES (1, 'Haze', 'haze'), "
        "(2, 'Haze feat. Asmarina', 'haze feat asmarina'), (3, 'Coolio ft. L.V.', 'coolio ft l v'), "
        "(4, 'Coolio feat. 40 Thevz', 'coolio feat 40 thevz'), (5, 'Celo & Abdi', 'celo abdi')",
        "INSERT INTO albums (id, title, title_normalized, artist_id, year) VALUES "
        "(1, 'Blues', 'blues', 1, NULL), (2, 'Blues', 'blues', 2, 2017), "
        "(3, 'Paradise', 'paradise', 3, 1995)",
        "INSERT INTO album_favorites VALUES (1, 2, :now)",
        track + "(1, 'aa000000001', 'Eins', 1, 1, 'ready', 's', 'c', :now)",
        track + "(2, 'aa000000002', 'Zwei', 2, 2, 'ready', 's', 'c', :now)",
        track + "(3, 'aa000000003', 'Drei (feat. L.V.)', 3, 3, 'ready', 's', 'c', :now)",
        track + "(4, 'aa000000004', 'Vier', 4, NULL, 'ready', 's', 'c', :now)",
        "INSERT INTO likes VALUES (1, 2, :now)",
        "INSERT INTO tracks_fts (rowid, title, artist, album) "
        "VALUES (2, 'Zwei', 'Haze feat. Asmarina', 'Blues')",
    )

    command.upgrade(config, "head")

    with engine.connect() as db:

        def rows(statement: str) -> list[tuple[object, ...]]:
            return [tuple(row) for row in db.execute(text(statement))]

        assert rows("PRAGMA foreign_key_check") == []
        assert rows("SELECT name, name_normalized FROM artists ORDER BY name") == [
            ("Celo & Abdi", "celo abdi"),
            ("Coolio", "coolio"),
            ("Haze", "haze"),
        ]
        assert rows(
            "SELECT t.title, a.name, t.album_id FROM tracks t "
            "JOIN artists a ON a.id = t.artist_id ORDER BY t.id"
        ) == [
            ("Eins", "Haze", 1),
            ("Zwei (feat. Asmarina)", "Haze", 1),
            ("Drei (feat. L.V.)", "Coolio", 3),
            ("Vier (feat. 40 Thevz)", "Coolio", None),
        ]
        assert rows(
            "SELECT al.id, a.name, al.year FROM albums al "
            "JOIN artists a ON a.id = al.artist_id ORDER BY al.id"
        ) == [(1, "Haze", 2017), (3, "Coolio", 1995)]
        assert rows("SELECT user_id, album_id FROM album_favorites") == [(1, 1)]
        assert rows("SELECT track_id FROM likes") == [(2,)]
        assert rows("SELECT rowid FROM tracks_fts WHERE tracks_fts MATCH 'haze' ORDER BY rowid") == [
            (1,),
            (2,),
        ]
        assert rows("SELECT rowid FROM tracks_fts WHERE tracks_fts MATCH 'asmarina'") == [(2,)]
    engine.dispose()
