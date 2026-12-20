# 041 Admin API: stats, yt-dlp update with self-restart, cookies

Status: done
Depends on: 040
Milestone: M3

## Goal

Admins see storage usage, track and job numbers, the yt-dlp version and important timestamps; they can update yt-dlp
(the app restarts itself gracefully afterwards) and upload or remove a cookies.txt.

## Background

- SPEC §3.5 (yt-dlp update and restart, cookies), §6.2 "Admin", appendix B "Admin" (stats shape), decision 16.
- Installed version: `importlib.metadata.version("yt-dlp")` read in a subprocess
  (`[sys.executable, "-c", "import importlib.metadata as m; print(m.version('yt-dlp'))"]`) after an upgrade, because the
  running process may have cached metadata.
- Upgrade command: `["uv", "pip", "install", "--python", sys.executable, "--upgrade", "yt-dlp"]`, timeout 120 s; non-zero
  exit, timeout or missing `uv` → `AppError(502, "update_failed", <last stderr line>)`. Set `ytdlp_last_check_at` (always)
  and `ytdlp_last_update_at` (only when the version changed) in `server_state`. Version changed → `restart.request()`.
- `RestartController`: `pending: bool`; `request()` sets it; `maybe_exit(active_items: int)` calls the exit function when
  pending and nothing is active. Default exit function: `os.kill(os.getpid(), signal.SIGTERM)` (uvicorn shuts down
  gracefully, Docker's restart policy starts the container again). The worker checks `restart.pending` before claiming
  (claims nothing while pending) and calls `maybe_exit(running_count)` after each finished item and in its idle loop.
- Stats: tracks by status (`pending` counts pending + downloading + processing), users count, storage = sum of file sizes
  under `audio/`, `covers/`, `backups/` (`os.scandir` recursively), `db_bytes` = db file + `-wal` + `-shm` if present,
  `shutil.disk_usage(data_dir)`; ytdlp `{version, last_check_at, last_update_at, restart_pending}` (version via
  `downloader.ytdlp_version()`); `last_download_success_at`, `last_backup_at`, `cookies {present, uploaded_at}`, `config
  {max_parallel_downloads, public_url}`, `jobs_active` = jobs with status queued/running. Timestamps from `server_state`
  are returned as stored ISO strings (or null).
- Cookies upload: multipart `file`, max 1 MB (413 `too_large`), first non-empty line must be `# Netscape HTTP Cookie File`
  or `# HTTP Cookie File` (400 `invalid_cookies`); write atomically to `settings.cookies_path` with mode 0600; set
  `cookies_uploaded_at`. DELETE removes the file (ignore missing) and the key.

## Files

- `backend/src/betterspotify/ytdlp_admin.py` (new):
  ```python
  class RestartController:
      def __init__(self, exit_fn: Callable[[], None] | None = None) -> None: ...
      pending: bool
      def request(self) -> None: ...
      def maybe_exit(self, active_items: int) -> None: ...

  @dataclass(frozen=True)
  class UpgradeResult:
      old_version: str
      new_version: str
      changed: bool

  def installed_version() -> str: ...
  def upgrade_ytdlp(run: Callable[[list[str]], subprocess.CompletedProcess[str]] = ..., version_fn: Callable[[], str] = installed_version) -> UpgradeResult: ...
  ```
- `backend/src/betterspotify/worker.py`: honor `app.state.restart` (pass the controller into `Worker`)
- `backend/src/betterspotify/main.py`: `app.state.restart = RestartController()`, pass it to the worker
- `backend/src/betterspotify/api/admin.py` (new): `GET /api/admin/stats`, `POST /api/admin/ytdlp/update`,
  `PUT/DELETE /api/admin/cookies` (all `require_admin`); the update endpoint calls `upgrade_ytdlp` through a dependency
  (`get_upgrader`) so tests can replace it
- `backend/tests/test_admin.py` (new)

## Acceptance criteria

- [x] Stats as admin → all keys of appendix B; `storage.audio_bytes` equals the size of the test audio files; a user →
      403 `forbidden`
- [x] Update with a fake upgrader returning a new version → 200 `{old_version, new_version, restart_pending: true}`,
      `ytdlp_last_update_at` set; same version → `restart_pending: false`; a failing run → 502 `update_failed`
- [x] `RestartController(exit_fn=fake)`: `request()` then `maybe_exit(1)` → not called; `maybe_exit(0)` → called once
- [x] Worker with `restart.pending` set claims nothing (queued items stay queued) and calls the exit function when idle
- [x] Cookies: valid upload → 204, file exists with mode 0600, `cookies.present` true; invalid first line → 400
      `invalid_cookies`; > 1 MB → 413; DELETE → file gone, `present` false
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Never run the real upgrade in tests.
- No `os._exit`/`sys.exit` in request handlers.

## Report

(written by the implementer)

Changed files:

- `backend/src/betterspotify/ytdlp_admin.py` (new): `RestartController` (pending flag, `maybe_exit` calls the exit
  function — default SIGTERM to self — only when nothing is active), frozen `UpgradeResult`, `installed_version()`
  read via a fresh subprocess, `upgrade_ytdlp(run, version_fn)` running `uv pip install --upgrade yt-dlp` with a
  120 s timeout; non-zero exit, timeout or missing `uv` → `AppError(502, "update_failed", <last stderr line>)`.
- `backend/src/betterspotify/worker.py`: `Worker` takes an optional `restart` controller; `_start_items` claims
  nothing while `restart.pending`, and `run()`/`run_until_idle()` call `restart.maybe_exit(active)` after each
  finished batch and in the idle loop.
- `backend/src/betterspotify/main.py`: `app.state.restart = RestartController()`, passed into the worker.
- `backend/src/betterspotify/api/admin.py` (new): `GET /api/admin/stats` (all appendix B keys: track counts with
  `pending` = pending+downloading+processing, users, recursive audio/covers/backups sizes via `os.scandir`, db bytes
  including `-wal`/`-shm`, `shutil.disk_usage`, ytdlp version/check/update/restart, timestamps from `server_state`,
  cookies, config, `jobs_active` = queued/running jobs), `POST /api/admin/ytdlp/update` (sets `ytdlp_last_check_at`
  always, `ytdlp_last_update_at` only on version change, requests the restart on change; the upgrade runs through the
  `get_upgrader` dependency so tests never touch `uv`), `PUT/DELETE /api/admin/cookies` (chunked read with a 1 MB
  limit → 413 `too_large`, first non-empty line check → 400 `invalid_cookies`, atomic write with mode 0600, DELETE
  removes file and `cookies_uploaded_at` key). All endpoints `require_admin`.
- `backend/tests/test_admin.py` (new): 12 tests covering every acceptance criterion; the update tests replace
  `get_upgrader`, so the real upgrade is never run.

Checks:

- `scripts/check.sh`: green — backend 373 passed, mypy clean, ruff clean, frontend 238 passed, vite build ok.

Acceptance criteria: all six met (checked above).

Deviations / notes:

- `ytdlp_last_check_at` is committed before the upgrade runs, so a failing update still records the check ("always").
- `installed_version()` falls back to the imported `yt_dlp.version.__version__` if the subprocess prints nothing.
- Response models are defined in `api/admin.py` instead of `schemas.py`, since the task only names `api/admin.py`.
- No open questions.

Rework 1 (implementation, 2026-12-20): addressed both round 1 findings. Changed files: `backend/src/betterspotify/ytdlp_admin.py` (default runner is now
`functools.partial(subprocess.run, timeout=UPGRADE_TIMEOUT_S, capture_output=True, text=True)`, so the upgrade is
bounded, output is captured as text and the last stderr line survives) and `backend/tests/test_admin.py` (four new
unit tests exercise `upgrade_ytdlp` directly: non-zero exit → 502 with the last non-empty stderr line,
`TimeoutExpired` → 502 `update_failed`, `FileNotFoundError` → 502 `update_failed`, and the exact
`uv pip install --upgrade` command plus `UpgradeResult` for same/different versions). Check commands:
`scripts/check.sh` green — backend 377 passed, mypy and ruff clean, frontend 238 passed, vite build ok.
Status `in review`.

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 373 passed, frontend 238 passed
- [x] `backend/src/betterspotify/ytdlp_admin.py:71` `upgrade_ytdlp`: the default `run` is bare `subprocess.run`, so the upgrade has no 120 s timeout (`UPGRADE_TIMEOUT_S` is never used), does not capture output and returns `bytes` rather than `str`/`None` stderr. A hanging `uv` hangs the request forever, and a failing run loses the last stderr line. Expected: default runner calls `subprocess.run(..., timeout=UPGRADE_TIMEOUT_S, capture_output=True, text=True)`, so a timeout raises `TimeoutExpired` and becomes `AppError(502, "update_failed", ...)`, and a non-zero exit reports the last stderr line. Fix e.g. with `functools.partial(subprocess.run, timeout=UPGRADE_TIMEOUT_S, capture_output=True, text=True)` as default (keep the injected `run(cmd)` signature). Fixed: the default runner is now `_DEFAULT_RUN = functools.partial(subprocess.run, timeout=UPGRADE_TIMEOUT_S, capture_output=True, text=True)`; the injected `run(cmd)` signature is unchanged.
- [x] `backend/tests/test_admin.py:112` update failure test only replaces `get_upgrader` with a fake that raises `AppError`, so `upgrade_ytdlp` itself is never exercised. Expected: tests for `upgrade_ytdlp(run=fake, version_fn=fake)` covering non-zero exit (502 with the last non-empty stderr line), `subprocess.TimeoutExpired` (502 `update_failed`) and `FileNotFoundError` (502 `update_failed`), plus a same/different version case checking `UpgradeResult` and that `run` is called with `["uv", "pip", "install", "--python", sys.executable, "--upgrade", "yt-dlp"]`. Fixed: added four unit tests for `upgrade_ytdlp` itself (non-zero exit with last stderr line, timeout, missing `uv`, and the command/`UpgradeResult` for same and different versions).

### Round 2 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 377 passed, frontend 238 passed
- [x] Round 1 findings verified fixed: default upgrade runner is now `functools.partial(subprocess.run, timeout=UPGRADE_TIMEOUT_S, capture_output=True, text=True)` (`ytdlp_admin.py:79`), and `tests/test_admin.py` exercises `upgrade_ytdlp` directly for non-zero exit (last non-empty stderr line), `TimeoutExpired`, `FileNotFoundError` and the exact `uv pip install --python … --upgrade yt-dlp` command with same/different version `UpgradeResult`. No new findings.
