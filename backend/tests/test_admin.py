"""Admin API tests."""

import asyncio
import stat
import subprocess
import sys
from typing import cast
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from betterspotify.api.admin import MAX_COOKIES_BYTES, get_upgrader
from betterspotify.config import Settings
from betterspotify.errors import AppError
from betterspotify.models import ImportJobItem, get_server_state
from betterspotify.worker import Worker
from betterspotify.ytdlp_admin import (
    UPGRADE_TIMEOUT_S,
    RestartController,
    UpgradeResult,
    upgrade_ytdlp,
)
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session

VIDEO_ID = "dQw4w9WgXcQ"
VALID_COOKIES = (
    b"# Netscape HTTP Cookie File\n# comment\n.youtube.com\tTRUE\t/\tFALSE\t2147483647\tname\tvalue\n"
)


def app_for(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def audio_total(settings: Settings) -> int:
    return sum(path.stat().st_size for path in settings.audio_dir.rglob("*") if path.is_file())


def test_stats_as_admin(admin_client: TestClient, settings: Settings) -> None:
    with db_session(admin_client) as db:
        create_track(db, settings, "dQw4w9WgXcQ", status="ready")
        create_track(db, settings, "aN3nP1MbKo0", status="failed")
        create_track(db, settings, "JgG2ebIZw2E", status="pending", with_file=False)
    response = admin_client.get("/api/admin/stats")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {
        "tracks",
        "users",
        "storage",
        "ytdlp",
        "last_download_success_at",
        "last_backup_at",
        "cookies",
        "config",
        "jobs_active",
    }
    assert body["tracks"] == {"total": 3, "ready": 1, "failed": 1, "pending": 1}
    assert body["users"] == 1
    assert body["storage"]["audio_bytes"] == audio_total(settings)
    assert body["storage"]["audio_bytes"] > 0
    assert set(body["storage"]) == {
        "audio_bytes",
        "covers_bytes",
        "db_bytes",
        "backups_bytes",
        "disk_free_bytes",
        "disk_total_bytes",
    }
    assert body["storage"]["db_bytes"] > 0
    assert set(body["ytdlp"]) == {
        "version",
        "updates_enabled",
        "last_check_at",
        "last_update_at",
        "restart_pending",
    }
    assert body["ytdlp"]["updates_enabled"] is False
    assert body["ytdlp"]["version"]
    assert body["ytdlp"]["last_check_at"] is None
    assert body["ytdlp"]["restart_pending"] is False
    assert body["cookies"] == {"present": False, "uploaded_at": None}
    assert body["config"] == {
        "max_parallel_downloads": settings.max_parallel_downloads,
        "public_url": settings.public_url,
    }
    assert body["jobs_active"] == 0


def test_stats_for_non_admin(client_factory) -> None:
    user_client = client_factory("normal", role="user")
    response = user_client.get("/api/admin/stats")
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "forbidden"


def test_updates_disabled_by_default(admin_client: TestClient) -> None:
    app = app_for(admin_client)
    upgrader = Mock()
    app.dependency_overrides[get_upgrader] = lambda: upgrader
    assert admin_client.post("/api/admin/ytdlp/update").status_code == 403
    upgrader.assert_not_called()
    assert not app.state.restart.pending
    with db_session(admin_client) as db:
        assert get_server_state(db, "ytdlp_last_check_at") is None


def test_update_with_new_version_requests_restart(admin_client: TestClient) -> None:
    app = app_for(admin_client)
    app.state.settings.ytdlp_updates = True
    app.dependency_overrides[get_upgrader] = lambda: lambda: UpgradeResult("2025.1.1", "2025.2.1", True)
    response = admin_client.post("/api/admin/ytdlp/update")
    assert response.status_code == 200
    assert response.json() == {
        "old_version": "2025.1.1",
        "new_version": "2025.2.1",
        "restart_pending": True,
    }
    assert app.state.restart.pending is True
    with db_session(admin_client) as db:
        assert get_server_state(db, "ytdlp_last_check_at") is not None
        assert get_server_state(db, "ytdlp_last_update_at") is not None


def test_update_with_same_version_does_not_restart(admin_client: TestClient) -> None:
    app = app_for(admin_client)
    app.state.settings.ytdlp_updates = True
    app.dependency_overrides[get_upgrader] = lambda: lambda: UpgradeResult("2025.1.1", "2025.1.1", False)
    response = admin_client.post("/api/admin/ytdlp/update")
    assert response.status_code == 200
    assert response.json()["restart_pending"] is False
    assert app.state.restart.pending is False
    with db_session(admin_client) as db:
        assert get_server_state(db, "ytdlp_last_check_at") is not None
        assert get_server_state(db, "ytdlp_last_update_at") is None


def test_update_failure_returns_update_failed(admin_client: TestClient) -> None:
    app = app_for(admin_client)
    app.state.settings.ytdlp_updates = True

    def failing() -> UpgradeResult:
        raise AppError(502, "update_failed", "ERROR: uv not found")

    app.dependency_overrides[get_upgrader] = lambda: failing
    response = admin_client.post("/api/admin/ytdlp/update")
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "update_failed"


def _completed(args: list[str], returncode: int, stderr: str = "") -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess(args, returncode, stdout="", stderr=stderr)


def test_upgrade_ytdlp_non_zero_exit_reports_last_stderr_line() -> None:
    commands: list[list[str]] = []

    def failing_run(command: list[str]) -> subprocess.CompletedProcess[str]:
        commands.append(command)
        return _completed(command, 1, "ERROR: no matching distribution\nERROR: uv not found\n")

    try:
        upgrade_ytdlp(run=failing_run, version_fn=lambda: "2025.1.1")
    except AppError as exc:
        assert exc.status == 502
        assert exc.code == "update_failed"
        assert exc.message == "ERROR: uv not found"
    else:
        raise AssertionError("expected AppError")


def test_upgrade_ytdlp_timeout_becomes_update_failed() -> None:
    def timing_out_run(command: list[str]) -> subprocess.CompletedProcess[str]:
        raise subprocess.TimeoutExpired(command, UPGRADE_TIMEOUT_S)

    try:
        upgrade_ytdlp(run=timing_out_run, version_fn=lambda: "2025.1.1")
    except AppError as exc:
        assert exc.status == 502
        assert exc.code == "update_failed"
    else:
        raise AssertionError("expected AppError")


def test_upgrade_ytdlp_missing_uv_becomes_update_failed() -> None:
    def missing_uv(command: list[str]) -> subprocess.CompletedProcess[str]:
        raise FileNotFoundError("uv")

    try:
        upgrade_ytdlp(run=missing_uv, version_fn=lambda: "2025.1.1")
    except AppError as exc:
        assert exc.status == 502
        assert exc.code == "update_failed"
    else:
        raise AssertionError("expected AppError")


def test_upgrade_ytdlp_runs_expected_command_and_reports_versions() -> None:
    commands: list[list[str]] = []

    def ok_run(command: list[str]) -> subprocess.CompletedProcess[str]:
        commands.append(command)
        return _completed(command, 0)

    versions = iter(["2025.1.1", "2025.2.1"])
    result = upgrade_ytdlp(run=ok_run, version_fn=lambda: next(versions))
    assert result == UpgradeResult(old_version="2025.1.1", new_version="2025.2.1", changed=True)
    assert commands == [["uv", "pip", "install", "--python", sys.executable, "--upgrade", "yt-dlp[default]"]]

    same_commands: list[list[str]] = []

    def ok_run_same(command: list[str]) -> subprocess.CompletedProcess[str]:
        same_commands.append(command)
        return _completed(command, 0)

    same_result = upgrade_ytdlp(run=ok_run_same, version_fn=lambda: "2025.1.1")
    assert same_result == UpgradeResult(old_version="2025.1.1", new_version="2025.1.1", changed=False)


def test_restart_controller_exits_only_when_idle() -> None:
    calls: list[int] = []
    controller = RestartController(exit_fn=lambda: calls.append(1))
    assert controller.pending is False
    controller.request()
    assert controller.pending is True
    controller.maybe_exit(1)
    assert calls == []
    controller.maybe_exit(0)
    assert len(calls) == 1


def test_worker_with_pending_restart_claims_nothing_and_exits(
    admin_client: TestClient, settings: Settings
) -> None:
    fake = FakeDownloader()
    fake.videos[VIDEO_ID] = fake_video(VIDEO_ID)
    app = app_for(admin_client)
    app.state.downloader = fake
    response = admin_client.post(
        "/api/import", json={"url": f"https://www.youtube.com/watch?v={VIDEO_ID}", "mode": "video"}
    )
    assert response.status_code == 201
    calls: list[int] = []
    controller = RestartController(exit_fn=lambda: calls.append(1))
    controller.request()
    worker = Worker(
        app.state.sessionmaker,
        settings,
        lambda: app.state.downloader,
        app.state.events,
        restart=controller,
    )
    asyncio.run(worker.run_until_idle())
    assert calls == [1]
    with db_session(admin_client) as db:
        item = db.scalar(select(ImportJobItem))
        assert item is not None
        assert item.status == "queued"
        assert item.attempts == 0


def test_upload_valid_cookies(admin_client: TestClient, settings: Settings) -> None:
    response = admin_client.put(
        "/api/admin/cookies", files={"file": ("cookies.txt", VALID_COOKIES, "text/plain")}
    )
    assert response.status_code == 204
    path = settings.cookies_path
    assert path.is_file()
    assert path.read_bytes() == VALID_COOKIES
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    stats = admin_client.get("/api/admin/stats").json()
    assert stats["cookies"]["present"] is True
    assert stats["cookies"]["uploaded_at"] is not None
    with db_session(admin_client) as db:
        assert get_server_state(db, "cookies_uploaded_at") is not None


def test_upload_invalid_first_line(admin_client: TestClient, settings: Settings) -> None:
    response = admin_client.put(
        "/api/admin/cookies", files={"file": ("cookies.txt", b"garbage header\n", "text/plain")}
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_cookies"
    assert not settings.cookies_path.exists()


def test_upload_too_large(admin_client: TestClient, settings: Settings) -> None:
    data = b"# Netscape HTTP Cookie File\n" + b"a" * MAX_COOKIES_BYTES
    response = admin_client.put("/api/admin/cookies", files={"file": ("cookies.txt", data, "text/plain")})
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "too_large"
    assert not settings.cookies_path.exists()


def test_delete_cookies(admin_client: TestClient, settings: Settings) -> None:
    upload = admin_client.put(
        "/api/admin/cookies", files={"file": ("cookies.txt", VALID_COOKIES, "text/plain")}
    )
    assert upload.status_code == 204
    response = admin_client.delete("/api/admin/cookies")
    assert response.status_code == 204
    assert not settings.cookies_path.exists()
    stats = admin_client.get("/api/admin/stats").json()
    assert stats["cookies"] == {"present": False, "uploaded_at": None}


def test_delete_missing_cookies_is_idempotent(admin_client: TestClient) -> None:
    response = admin_client.delete("/api/admin/cookies")
    assert response.status_code == 204
