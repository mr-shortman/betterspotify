"""SQLite engine and session handling. Synchronous SQLAlchemy 2; FastAPI runs sync endpoints in threads."""

from collections.abc import Iterator
from pathlib import Path
from typing import Any

from fastapi import Request
from sqlalchemy import Engine, create_engine, event
from sqlalchemy.orm import Session, sessionmaker


def make_engine(db_path: Path) -> Engine:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    # No limit of connections: requests keep theirs while they wait for the lock of the player, and whoever
    # has the lock needs one as well. With a limit both wait for each other. `limit_concurrency` bounds them.
    engine = create_engine(
        f"sqlite:///{db_path}",
        hide_parameters=True,
        max_overflow=-1,
        connect_args={"check_same_thread": False, "timeout": 30},
    )

    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_conn: Any, _record: Any) -> None:
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA foreign_keys=ON")
        cur.execute("PRAGMA busy_timeout=30000")
        cur.close()

    return engine


def make_sessionmaker(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, expire_on_commit=False)


def begin_write(db: Session) -> None:
    """Keep the next read and write together. SQLite's default driver starts a transaction on DML only."""
    db.connection().exec_driver_sql("BEGIN IMMEDIATE")


def get_db(request: Request) -> Iterator[Session]:
    """FastAPI dependency: one session per request, committed by the endpoint itself."""
    session_factory: sessionmaker[Session] = request.app.state.sessionmaker
    with session_factory() as session:
        yield session
