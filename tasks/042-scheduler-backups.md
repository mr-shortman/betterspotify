# 042 Daily background jobs: backups, yt-dlp check, cleanup

Status: open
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

- [ ] `run_backup` creates `backups/betterspotify-2026-12-20.db`, which opens with sqlite3 and contains the users table
      rows; a second call on the same day returns None
- [ ] With 9 backup files, `prune_backups` deletes the 2 oldest by name
- [ ] `tick` with `last_backup_at` 25 h ago runs a backup; 2 h ago does not
- [ ] `tick` with `ytdlp_last_check_at` missing calls the (fake) upgrader once and sets the key; a raising upgrader is
      logged and the key is still set; a changed version sets `restart.pending`
- [ ] Expired sessions are deleted, valid ones stay; an invite expired 8 days ago is deleted, one expired 1 day ago stays
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No cron or systemd timers: in-process loop only.
- Do not back up audio files.

## Report

(written by the implementer)

## Review

(written by the reviewer)
