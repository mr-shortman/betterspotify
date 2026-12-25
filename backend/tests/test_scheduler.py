"""Scheduler and backup tests. No network: the upgrader is always replaced."""

import asyncio
import logging
import sqlite3
from datetime import date, timedelta
from pathlib import Path
from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from homejam import backup as backup_module
from homejam.backup import main, prune_backups, run_backup, write_latest
from homejam.config import Settings
from homejam.errors import AppError
from homejam.models import Invite, UserSession, get_server_state, set_server_state, utcnow
from homejam.scheduler import Scheduler
from homejam.ytdlp_admin import UpgradeResult
from tests.helpers import create_user, db_session

TODAY = date(2026, 12, 20)


def app_for(client: TestClient) -> FastAPI:
    """Starlette types TestClient.app as an ASGI callable; the fixture builds a FastAPI instance."""
    return cast(FastAPI, client.app)


def make_scheduler(client: TestClient) -> Scheduler:
    scheduler = Scheduler(app_for(client).state)
    scheduler.upgrader = FakeUpgrader()
    return scheduler


class FakeUpgrader:
    """Stands in for `upgrade_ytdlp`: counts calls, returns a fixed result or raises."""

    def __init__(self, result: UpgradeResult | None = None, error: Exception | None = None) -> None:
        self.result = result if result is not None else UpgradeResult("1.0", "1.0", False)
        self.error = error
        self.calls = 0

    def __call__(self) -> UpgradeResult:
        self.calls += 1
        if self.error is not None:
            raise self.error
        return self.result


def test_run_backup_creates_snapshot_with_user_rows(admin_client: TestClient, settings: Settings) -> None:
    with db_session(admin_client) as db:
        create_user(db, "alice")
    path = run_backup(app_for(admin_client).state.engine, settings, TODAY)
    assert path == settings.backups_dir / "homejam-2026-12-20.db"
    assert path.is_file()
    connection = sqlite3.connect(path)
    try:
        usernames = [row[0] for row in connection.execute("SELECT username FROM users")]
    finally:
        connection.close()
    assert "alice" in usernames
    assert run_backup(app_for(admin_client).state.engine, settings, TODAY) is None


def test_prune_backups_deletes_the_oldest_by_name(tmp_path: Path) -> None:
    backups = tmp_path / "backups"
    backups.mkdir()
    for day in range(1, 10):
        (backups / f"homejam-2026-12-{day:02d}.db").write_bytes(b"snapshot")
    deleted = prune_backups(backups)
    assert {path.name for path in deleted} == {"homejam-2026-12-01.db", "homejam-2026-12-02.db"}
    remaining = sorted(path.name for path in backups.glob("homejam-*.db"))
    assert remaining == [f"homejam-2026-12-{day:02d}.db" for day in range(3, 10)]


def test_latest_snapshot_is_replaced_and_survives_the_daily_pruning(
    admin_client: TestClient, settings: Settings
) -> None:
    engine = app_for(admin_client).state.engine
    latest = write_latest(engine, settings)
    with db_session(admin_client) as db:
        create_user(db, "alice")
    assert write_latest(engine, settings) == latest == settings.backups_dir / "latest.db"
    connection = sqlite3.connect(latest)
    try:
        assert ("alice",) in connection.execute("SELECT username FROM users").fetchall()
        # A single file: nothing of it may be in a -wal file that is not copied.
        assert connection.execute("PRAGMA journal_mode").fetchone() == ("delete",)
    finally:
        connection.close()
    assert prune_backups(settings.backups_dir, keep=0) == []
    assert [path.name for path in settings.backups_dir.iterdir()] == ["latest.db"]


def test_failed_snapshot_keeps_the_last_one(
    admin_client: TestClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine = app_for(admin_client).state.engine
    latest = write_latest(engine, settings)
    before = latest.read_bytes()
    monkeypatch.setattr(
        backup_module, "_snapshot", lambda _engine, target: target.write_bytes(b"no database")
    )
    with pytest.raises(sqlite3.DatabaseError):
        write_latest(engine, settings)
    assert latest.read_bytes() == before
    assert [path.name for path in settings.backups_dir.iterdir()] == ["latest.db"]


def test_backup_command_does_not_invent_a_database(
    settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings.data_dir = tmp_path / "wrong"
    monkeypatch.setattr(backup_module, "get_settings", lambda: settings)
    with pytest.raises(SystemExit, match="no database"):
        main()
    assert not settings.data_dir.exists()


def test_tick_runs_backup_when_last_backup_is_old(admin_client: TestClient, settings: Settings) -> None:
    scheduler = make_scheduler(admin_client)
    now = utcnow()
    with db_session(admin_client) as db:
        set_server_state(db, "last_backup_at", (now - timedelta(hours=25)).isoformat())
        db.commit()
    asyncio.run(scheduler.tick(now))
    backup = settings.backups_dir / f"homejam-{now.date().isoformat()}.db"
    assert backup.is_file()
    with db_session(admin_client) as db:
        assert get_server_state(db, "last_backup_at") == now.isoformat()


def test_tick_skips_backup_when_recent(admin_client: TestClient, settings: Settings) -> None:
    scheduler = make_scheduler(admin_client)
    now = utcnow()
    with db_session(admin_client) as db:
        set_server_state(db, "last_backup_at", (now - timedelta(hours=2)).isoformat())
        db.commit()
    asyncio.run(scheduler.tick(now))
    assert not (settings.backups_dir / f"homejam-{now.date().isoformat()}.db").exists()


def test_daily_tick_skips_disabled_upgrades(admin_client: TestClient) -> None:
    scheduler = make_scheduler(admin_client)
    upgrader = FakeUpgrader()
    scheduler.upgrader = upgrader
    asyncio.run(scheduler.tick(utcnow()))
    assert upgrader.calls == 0


def test_tick_checks_ytdlp_once_and_sets_key(admin_client: TestClient, settings: Settings) -> None:
    settings.ytdlp_updates = True
    scheduler = make_scheduler(admin_client)
    upgrader = FakeUpgrader()
    scheduler.upgrader = upgrader
    now = utcnow()
    asyncio.run(scheduler.tick(now))
    assert upgrader.calls == 1
    with db_session(admin_client) as db:
        assert get_server_state(db, "ytdlp_last_check_at") == now.isoformat()


def test_tick_logs_upgrader_failure_and_still_sets_key(
    admin_client: TestClient, caplog: pytest.LogCaptureFixture, settings: Settings
) -> None:
    settings.ytdlp_updates = True
    scheduler = make_scheduler(admin_client)
    scheduler.upgrader = FakeUpgrader(error=AppError(502, "update_failed", "uv is not available"))
    now = utcnow()
    with caplog.at_level(logging.WARNING, logger="homejam.scheduler"):
        asyncio.run(scheduler.tick(now))
    with db_session(admin_client) as db:
        assert get_server_state(db, "ytdlp_last_check_at") == now.isoformat()
    assert "yt-dlp check failed" in caplog.text


def test_tick_requests_restart_on_version_change(admin_client: TestClient, settings: Settings) -> None:
    settings.ytdlp_updates = True
    scheduler = make_scheduler(admin_client)
    scheduler.upgrader = FakeUpgrader(UpgradeResult("2024.01.01", "2024.02.01", True))
    asyncio.run(scheduler.tick(utcnow()))
    assert app_for(admin_client).state.restart.pending


def test_tick_deletes_expired_sessions_and_old_invites(admin_client: TestClient) -> None:
    scheduler = make_scheduler(admin_client)
    now = utcnow()
    with db_session(admin_client) as db:
        user = create_user(db, "bob")
        db.add_all(
            [
                UserSession(
                    id="expired",
                    user_id=user.id,
                    created_at=now,
                    last_seen_at=now,
                    expires_at=now - timedelta(days=1),
                    user_agent=None,
                ),
                UserSession(
                    id="valid",
                    user_id=user.id,
                    created_at=now,
                    last_seen_at=now,
                    expires_at=now + timedelta(days=30),
                    user_agent=None,
                ),
                Invite(
                    token="invite-expired-8-days",
                    created_by=user.id,
                    created_at=now - timedelta(days=20),
                    expires_at=now - timedelta(days=8),
                    used_by=None,
                    used_at=None,
                ),
                Invite(
                    token="invite-expired-1-day",
                    created_by=user.id,
                    created_at=now - timedelta(days=3),
                    expires_at=now - timedelta(days=1),
                    used_by=None,
                    used_at=None,
                ),
                Invite(
                    token="invite-used-10-days",
                    created_by=user.id,
                    created_at=now - timedelta(days=30),
                    expires_at=now + timedelta(days=30),
                    used_by=user.id,
                    used_at=now - timedelta(days=10),
                ),
            ]
        )
        db.commit()
    asyncio.run(scheduler.tick(now))
    with db_session(admin_client) as db:
        # The admin login of the fixture adds one more live session; only the expired ones must be gone.
        session_ids = set(db.scalars(select(UserSession.id)))
        assert "valid" in session_ids
        assert "expired" not in session_ids
        assert set(db.scalars(select(Invite.token))) == {"invite-expired-1-day"}
