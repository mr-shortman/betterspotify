# 041 Admin API: stats, yt-dlp update with self-restart, cookies

Status: open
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

- [ ] Stats as admin → all keys of appendix B; `storage.audio_bytes` equals the size of the test audio files; a user →
      403 `forbidden`
- [ ] Update with a fake upgrader returning a new version → 200 `{old_version, new_version, restart_pending: true}`,
      `ytdlp_last_update_at` set; same version → `restart_pending: false`; a failing run → 502 `update_failed`
- [ ] `RestartController(exit_fn=fake)`: `request()` then `maybe_exit(1)` → not called; `maybe_exit(0)` → called once
- [ ] Worker with `restart.pending` set claims nothing (queued items stay queued) and calls the exit function when idle
- [ ] Cookies: valid upload → 204, file exists with mode 0600, `cookies.present` true; invalid first line → 400
      `invalid_cookies`; > 1 MB → 413; DELETE → file gone, `present` false
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Never run the real upgrade in tests.
- No `os._exit`/`sys.exit` in request handlers.

## Report

(written by the implementer)

## Review

(written by the reviewer)
