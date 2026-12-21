"""yt-dlp update with graceful self-restart (SPEC §3.5, decision 16).

yt-dlp is imported as a library, so an upgrade only takes effect after the process restarts. The update
endpoint upgrades in place with `uv pip install`, requests a restart when the version changed, and the worker
stops claiming items while the restart is pending and exits once nothing is running; Docker's restart policy
starts the container again."""

import functools
import os
import signal
import subprocess
import sys
from collections.abc import Callable
from dataclasses import dataclass

from betterspotify.errors import AppError

# The in-place upgrade has at most this long; anything else is reported as `update_failed`.
UPGRADE_TIMEOUT_S = 120
# Reading the version from a fresh subprocess must not hang either.
VERSION_TIMEOUT_S = 30

# The `default` extra pins the matching yt-dlp-ejs (YouTube challenge solver), so both upgrade together.
_UPGRADE_COMMAND = ("uv", "pip", "install", "--python", sys.executable, "--upgrade", "yt-dlp[default]")


class RestartController:
    """Tracks a pending self-restart: `request()` marks it, `maybe_exit(active_items)` exits only when the
    worker has nothing running. `exit_fn` is replaceable in tests; the default sends SIGTERM to this process
    so uvicorn shuts down gracefully."""

    def __init__(self, exit_fn: Callable[[], None] | None = None) -> None:
        self._exit_fn = exit_fn if exit_fn is not None else _terminate_self
        self.pending = False

    def request(self) -> None:
        self.pending = True

    def maybe_exit(self, active_items: int) -> None:
        if self.pending and active_items <= 0:
            self._exit_fn()


def _terminate_self() -> None:
    os.kill(os.getpid(), signal.SIGTERM)


@dataclass(frozen=True)
class UpgradeResult:
    old_version: str
    new_version: str
    changed: bool


def installed_version() -> str:
    """The yt-dlp version from a fresh subprocess, because the running process may have cached the old
    metadata after an upgrade. Falls back to the imported version if the subprocess says nothing."""
    result = subprocess.run(
        [sys.executable, "-c", "import importlib.metadata as m; print(m.version('yt-dlp'))"],
        capture_output=True,
        text=True,
        timeout=VERSION_TIMEOUT_S,
        check=False,
    )
    version = result.stdout.strip()
    if version:
        return version
    from betterspotify.downloader import ytdlp_version

    return ytdlp_version()


# The upgrade must have a timeout and captured output, so a hanging `uv` cannot hang the request and the
# last stderr line survives for the error message.
_DEFAULT_RUN = functools.partial(subprocess.run, timeout=UPGRADE_TIMEOUT_S, capture_output=True, text=True)


def upgrade_ytdlp(
    run: Callable[[list[str]], subprocess.CompletedProcess[str]] = _DEFAULT_RUN,
    version_fn: Callable[[], str] = installed_version,
) -> UpgradeResult:
    """Upgrade yt-dlp in place. A non-zero exit, a timeout or a missing `uv` becomes
    `AppError(502, "update_failed", <last stderr line>)` (SPEC §3.5)."""
    old_version = version_fn()
    try:
        result = run(list(_UPGRADE_COMMAND))
    except FileNotFoundError as exc:
        raise AppError(502, "update_failed", "uv is not available") from exc
    except subprocess.TimeoutExpired as exc:
        raise AppError(502, "update_failed", "yt-dlp update timed out") from exc
    if result.returncode != 0:
        raise AppError(502, "update_failed", _last_output_line(result.stderr) or "yt-dlp update failed")
    new_version = version_fn()
    return UpgradeResult(old_version=old_version, new_version=new_version, changed=old_version != new_version)


def _last_output_line(text: str | None) -> str:
    if not text:
        return ""
    lines = [line for line in text.splitlines() if line.strip()]
    return lines[-1].strip() if lines else ""
