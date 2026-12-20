# 042 Daily background jobs: backups, yt-dlp check, cleanup

Status: done
Depends on: 041
Milestone: M3

## Goal

An hourly tick takes a daily SQLite backup (keeping the 7 newest), checks/updates yt-dlp once a day, and deletes expired
sessions and invites.

## Background

- SPEC §3.5 (daily yt-dlp check), §8 (backup, background loops).
- Backup: `VACUUM INTO '<backups_dir>/betterspotify-YYYY-MM-DD.db'` (UTC date) through the engine (`text()`, the path
  as a bound parameter is not allowed in `VACUUM INTO` → quote it safely: the path is built by the app, contains no
  quote; still replace `'` by `''`). If the file of today exists, skip. Then delete all but the 7 newest
  `betterspotify-*.db` files (by name). Set `last_backup_at`.
- `tick(now)`: backup if `last_backup_at` is missing or older than 24 h; yt-dlp upgrade (via `upgrade_ytdlp` in a thread)
  if `ytdlp_last_check_at` is missing or older than 24 h — failures are logged, never raised, and still set
  `ytdlp_last_check_at` so it does not retry every hour; a changed version requests the restart; delete sessions with
  `expires_at < now` and invites with `expires_at < now - 7 days` or used more than 7 days ago.
- `Scheduler.run()`: `tick` at startup, then every hour (`asyncio.sleep(3600)`), exceptions logged and the loop continues.
  Started in `lifespan` only when `settings.run_background_tasks`.

## Files

- `backend/src/betterspotify/backup.py` (new): `run_backup(engine: Engine, settings: Settings, today: date) -> Path | None`
  (None when skipped), `prune_backups(backups_dir: Path, keep: int = 7) -> list[Path]` (returns deleted files)
- `backend/src/betterspotify/scheduler.py` (new): `class Scheduler(app_state)` with `async tick(now: datetime) -> None`
  and `async run() -> None`; the upgrader and clock are attributes tests can replace
- `backend/src/betterspotify/main.py`: start/cancel the scheduler task in `lifespan`
- `backend/tests/test_scheduler.py` (new)

## Acceptance criteria

- [x] `run_backup` creates `backups/betterspotify-2026-12-20.db`, which opens with sqlite3 and contains the users table
      rows; a second call on the same day returns None
- [x] With 9 backup files, `prune_backups` deletes the 2 oldest by name
- [x] `tick` with `last_backup_at` 25 h ago runs a backup; 2 h ago does not
- [x] `tick` with `ytdlp_last_check_at` missing calls the (fake) upgrader once and sets the key; a raising upgrader is
      logged and the key is still set; a changed version sets `restart.pending`
- [x] Expired sessions are deleted, valid ones stay; an invite expired 8 days ago is deleted, one expired 1 day ago stays
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No cron or systemd timers: in-process loop only.
- Do not back up audio files.

## Report

(written by the implementer)

### Changed files

- `backend/src/betterspotify/backup.py` (new): `run_backup` (VACUUM INTO with safely quoted path, skips when today's
  file exists, then prunes) and `prune_backups` (keeps the 7 newest by name, returns the deleted files).
- `backend/src/betterspotify/scheduler.py` (new): `Scheduler(app_state)` with `tick(now)` (backup when due, yt-dlp
  check when due, session/invite cleanup) and `run()` (tick at startup, then every hour, exceptions logged); public
  `upgrader` and `now` attributes for tests; backup and upgrade run via `asyncio.to_thread`.
- `backend/src/betterspotify/main.py`: creates `app.state.scheduler` and starts/cancels its task in `lifespan`,
  only when `run_background_tasks` is on.
- `backend/tests/test_scheduler.py` (new): 8 tests covering all acceptance criteria; the upgrader is always a fake.

### Check commands

- `scripts/check.sh`: green — backend 385 passed (1 network test deselected), frontend 238 passed, ruff/mypy/tsc clean.

### Acceptance criteria

- run_backup/same-day skip: met — test opens the snapshot with sqlite3 and finds the user row; second call returns None.
- prune_backups with 9 files: met — deletes the 2 oldest by name, keeps 7.
- tick backup 25 h vs 2 h: met — both tested, `last_backup_at` is set to the tick time after a backup.
- ytdlp check: met — fake upgrader called once and key set; raising upgrader logged (caplog) with the key still set;
  changed version sets `restart.pending` (and `ytdlp_last_update_at`, mirroring the admin endpoint).
- session/invite cleanup: met — expired session deleted, valid one stays; invite expired 8 days ago deleted, one
  expired 1 day ago stays; also covers an invite used 10 days ago being deleted.
- `scripts/check.sh` green: met.

### Deviations and open questions

- `ytdlp_last_update_at` is also set when the scheduled check finds a version change, mirroring the admin update
  endpoint, so the admin page shows the update time (SPEC §3.5); the task text only mentioned `restart.pending`.
- `Scheduler` takes the app's `State` (as the task says `Scheduler(app_state)`); main.py builds it after
  `restart`/`settings`/`engine` are on the state.
- No test starts the scheduler task via lifespan with `run_background_tasks=True` (it would run the real
  `uv pip install`); the criteria only require `tick` behavior, and no existing test enables background tasks.

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-10-07)
Checks: scripts/check.sh green, backend 385 passed (1 deselected), frontend 238 passed, ruff/mypy/tsc clean
- No findings. All acceptance criteria are met and covered by tests; backup path quoting, pruning by name, the
  hourly tick, yt-dlp failure handling/restart request, and session/invite cleanup match the task and SPEC §3.5/§8.
