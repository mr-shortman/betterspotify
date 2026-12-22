"""Migration 0015 builds `tracks` again; everything that belongs to the tracks must survive that."""

from pathlib import Path

import pytest
from alembic import command
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError

from betterspotify.db import make_engine
from betterspotify.migrate import alembic_config

NOW = "2026-12-22 10:00:00.000000"
TABLES = ("tracks", "likes", "play_history", "playlist_tracks", "tracks_fts")


def _run(engine: Engine, *statements: str) -> None:
    with engine.begin() as db:
        for statement in statements:
            db.execute(text(statement), {"now": NOW})


def _add_track(engine: Engine, track_id: int, private_to: str | None = None) -> None:
    columns, values = ("", "") if private_to is None else (", private_to", f", {private_to}")
    _run(
        engine,
        "INSERT INTO tracks (id, youtube_id, title, artist_id, status, source_title, source_channel, "
        f"added_by, added_at, uploaded{columns}) "
        f"VALUES ({track_id}, 'abcdefghijk', 'T', 1, 'ready', 's', 'c', 1, :now, 1{values})",
    )


def _counts(engine: Engine) -> dict[str, int]:
    with engine.connect() as db:
        assert db.execute(text("PRAGMA foreign_key_check")).all() == []
        assert db.execute(text("PRAGMA foreign_keys")).scalar() == 1
        return {table: db.execute(text(f"SELECT COUNT(*) FROM {table}")).scalar_one() for table in TABLES}


def test_likes_history_and_playlists_survive(tmp_path: Path) -> None:
    engine = make_engine(tmp_path / "test.db")
    config = alembic_config(engine)
    command.upgrade(config, "0014")
    user = "INSERT INTO users (id, username, password_hash, role, created_at) VALUES "
    _run(
        engine,
        user + "(1, 'ada', 'x', 'admin', :now)",
        user + "(2, 'bob', 'x', 'user', :now)",
        "INSERT INTO artists (id, name, name_normalized) VALUES (1, 'A', 'a')",
        "INSERT INTO playlists (id, owner_id, name, created_at, updated_at) VALUES (1, 1, 'P', :now, :now)",
    )
    _add_track(engine, 7)
    _run(
        engine,
        "INSERT INTO likes VALUES (1, 7, :now)",
        "INSERT INTO play_history (user_id, track_id, played_at, played_ms) VALUES (1, 7, :now, 1)",
        "INSERT INTO playlist_tracks VALUES (1, 7, 0, 1, :now)",
        "INSERT INTO tracks_fts (rowid, title, artist, album) VALUES (7, 'T', 'A', '')",
    )
    complete = dict.fromkeys(TABLES, 1)

    command.upgrade(config, "0015")
    assert _counts(engine) == complete
    with engine.connect() as db:
        row = db.execute(text("SELECT id, youtube_id, uploaded, added_by, private_to FROM tracks")).one()
        assert tuple(row) == (7, "abcdefghijk", 1, 1, None)

    # Once for everybody and once per user.
    _add_track(engine, 8, "1")
    _add_track(engine, 9, "2")
    for private_to in ("NULL", "1"):
        with pytest.raises(IntegrityError):
            _add_track(engine, 10, private_to)

    command.downgrade(config, "0014")
    assert _counts(engine) == complete
    with pytest.raises(IntegrityError):
        _add_track(engine, 10)
    engine.dispose()
