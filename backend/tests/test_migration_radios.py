"""Migration 0025 builds `radios` again: the radio of every user must survive that."""

import json
from pathlib import Path

from alembic import command
from sqlalchemy import Engine, text

from homejam.db import make_engine
from homejam.migrate import alembic_config

NOW = "2026-12-24 10:00:00.000000"
LATER = "2026-12-24 11:00:00.000000"


def _state(track_id: int) -> str:
    return json.dumps({"seed": {"track_id": track_id, "youtube_id": "abcdefghijk"}, "entries": []})


def _radios(engine: Engine, columns: str) -> list[tuple[object, ...]]:
    with engine.connect() as db:
        return [tuple(row) for row in db.execute(text(f"SELECT {columns} FROM radios ORDER BY 1, 2"))]


def test_the_radio_of_every_user_survives(tmp_path: Path) -> None:
    engine = make_engine(tmp_path / "test.db")
    config = alembic_config(engine)
    command.upgrade(config, "0022")
    with engine.begin() as db:
        for user_id, name in ((1, "ada"), (2, "bob")):
            db.execute(
                text(
                    "INSERT INTO users (id, username, password_hash, role, created_at) "
                    "VALUES (:i, :n, 'x', 'user', :t)"
                ),
                {"i": user_id, "n": name, "t": NOW},
            )
            db.execute(
                text("INSERT INTO radios VALUES (:i, :s, :t)"),
                {"i": user_id, "s": _state(user_id * 10), "t": NOW},
            )

    command.upgrade(config, "0025")
    assert _radios(engine, "user_id, seed_track_id") == [(1, 10), (2, 20)]
    with engine.begin() as db:
        assert db.execute(text("SELECT DISTINCT show_radios FROM users")).scalars().all() == [1]
        db.execute(text("INSERT INTO radios VALUES (1, 11, :s, :t)"), {"s": _state(11), "t": LATER})

    command.downgrade(config, "0022")
    assert _radios(engine, "user_id, json_extract(state, '$.seed.track_id')") == [(1, 11), (2, 20)]
    with engine.begin() as db:
        db.execute(text("DELETE FROM users WHERE id = 1"))
    assert _radios(engine, "user_id, updated_at") == [(2, NOW)]
