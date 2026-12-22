"""Migration 0008 builds `outputs` again; the speakers in the accounts must survive that."""

from pathlib import Path

import pytest
from alembic import command
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError

from betterspotify.db import make_engine
from betterspotify.migrate import alembic_config

OUTPUT = (
    "INSERT INTO outputs (bridge_id, external_id, kind, name, last_seen_at) "
    "VALUES (1, :kind, :kind, 'x', :now)"
)
NOW = "2026-12-22 10:00:00.000000"


def _add(engine: Engine, kind: str) -> None:
    with engine.begin() as db:
        db.execute(text(OUTPUT), {"kind": kind, "now": NOW})


def _added(engine: Engine) -> list[tuple[int, str, str]]:
    query = "SELECT u.user_id, o.kind, u.created_at FROM user_outputs u JOIN outputs o ON o.id = u.output_id"
    with engine.connect() as db:
        return [(row[0], row[1], row[2]) for row in db.execute(text(query))]


def test_speakers_stay_in_the_accounts(tmp_path: Path) -> None:
    engine = make_engine(tmp_path / "test.db")
    config = alembic_config(engine)
    command.upgrade(config, "0007")
    with engine.begin() as db:
        user = (
            "INSERT INTO users (username, password_hash, role, created_at) VALUES ('ada', 'x', 'admin', :now)"
        )
        db.execute(text(user), {"now": NOW})
        bridge = "INSERT INTO bridges (owner_id, name, token_hash, created_at) VALUES (1, 'Home', 'x', :now)"
        db.execute(text(bridge), {"now": NOW})
    _add(engine, "sonos")
    with pytest.raises(IntegrityError):
        _add(engine, "snapcast")
    with engine.begin() as db:
        db.execute(text("INSERT INTO user_outputs VALUES (1, 1, :now)"), {"now": NOW})

    command.upgrade(config, "0008")
    assert _added(engine) == [(1, "sonos", NOW)]
    _add(engine, "snapcast")
    for kind in ("sonos", "radio"):  # the unique constraint and the check are still there
        with pytest.raises(IntegrityError):
            _add(engine, kind)

    command.downgrade(config, "0007")
    assert _added(engine) == [(1, "sonos", NOW)]
    with engine.connect() as db:
        assert db.execute(text("SELECT kind FROM outputs")).scalars().all() == ["sonos"]
        assert db.execute(text("PRAGMA foreign_key_check")).all() == []
    engine.dispose()
