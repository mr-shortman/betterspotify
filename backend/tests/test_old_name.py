"""A server from before the app was called Homejam keeps its data."""

import sqlite3
from contextlib import closing
from pathlib import Path

from sqlalchemy import text

from homejam.config import Settings
from homejam.db import make_engine
from homejam.migrate import upgrade_to_head
from homejam.old_name import adopt_old_data

NOW = "2026-12-22 10:00:00"


def _old_server(tmp_path: Path) -> Settings:
    settings = Settings(data_dir=tmp_path)
    engine = make_engine(tmp_path / "betterspotify.db")
    upgrade_to_head(engine)
    with engine.begin() as db:
        for statement in (
            "INSERT INTO users (id, username, password_hash, role, created_at) "
            "VALUES (1, 'ada', 'x', 'admin', :now)",
            "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, user_agent) "
            "VALUES ('s', 1, :now, :now, :now, 'betterspotify app (betterspotify, iPhone)')",
            "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) "
            "VALUES ('t', 1, :now, :now, :now)",
            "INSERT INTO devices (user_id, device_id, name, type, created_at, last_seen_at) "
            "VALUES (1, 'd', 'betterspotify on Linux', 'desktop', :now, :now)",
        ):
            db.execute(text(statement), {"now": NOW})
    engine.dispose()
    settings.backups_dir.mkdir()
    (settings.backups_dir / "betterspotify-2026-12-22.db").write_bytes(b"snapshot")
    return settings


def test_database_and_backups_get_the_new_name(tmp_path: Path) -> None:
    settings = _old_server(tmp_path)
    adopt_old_data(settings)
    assert sorted(path.name for path in tmp_path.iterdir()) == ["backups", "homejam.db"]
    assert [path.name for path in settings.backups_dir.iterdir()] == ["homejam-2026-12-22.db"]
    with closing(sqlite3.connect(settings.db_path)) as db:
        assert db.execute("SELECT user_agent FROM sessions ORDER BY id").fetchall() == [
            ("Homejam app (Homejam, iPhone)",),
            (None,),
        ]
        assert db.execute("SELECT name FROM devices").fetchall() == [("Homejam on Linux",)]


def test_changes_that_are_only_in_the_wal_survive(tmp_path: Path) -> None:
    settings = _old_server(tmp_path / "old")
    crashed = Settings(data_dir=tmp_path / "crashed")
    crashed.data_dir.mkdir()
    with closing(sqlite3.connect(settings.data_dir / "betterspotify.db")) as db:
        db.execute("PRAGMA journal_mode = WAL")
        db.execute(
            "INSERT INTO users (username, password_hash, role, created_at) VALUES ('bob', 'x', 'user', ?)",
            (NOW,),
        )
        db.commit()
        # The files as a killed server leaves them behind.
        for path in settings.data_dir.glob("betterspotify.db*"):
            (crashed.data_dir / path.name).write_bytes(path.read_bytes())
    assert (crashed.data_dir / "betterspotify.db-wal").stat().st_size > 0
    adopt_old_data(crashed)
    with closing(sqlite3.connect(crashed.db_path)) as db:
        assert db.execute("SELECT username FROM users ORDER BY id").fetchall() == [("ada",), ("bob",)]


def test_an_existing_database_is_never_replaced(tmp_path: Path) -> None:
    settings = _old_server(tmp_path)
    settings.db_path.write_bytes(b"new")
    adopt_old_data(settings)
    assert settings.db_path.read_bytes() == b"new"
    assert (tmp_path / "betterspotify.db").exists()
