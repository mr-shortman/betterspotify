# 013 Retries, restart recovery and job retry

Status: open
Depends on: 012
Milestone: M1

## Goal

Transient download errors are retried with backoff, interrupted items continue after a restart, and users can retry a job
with failed items.

## Background

- SPEC §3.3 "Errors and retries" and "Restart"; appendix B `POST /api/import/jobs/{id}/retry`.
- Transient = `downloader.TRANSIENT_CODES` (`network_error`, `unknown_error`; an unexpected exception counts as
  `unknown_error`). If transient and `item.attempts < 3`: item back to `queued`,
  `next_attempt_at = now + retry_delays[attempts - 1]` (10 s after the 1st attempt, 60 s after the 2nd), keep
  `error_code`/`error` for display, track back to `pending`; publish `job_item` and `track`. Otherwise `failed` as in 012.
  Permanent codes fail at once.
- Recovery (`Worker.recover()`): items `downloading`/`processing` → `queued` (attempts unchanged, `next_attempt_at` NULL,
  progress 0), their tracks → `pending`, `refresh_job` for the affected jobs. Called in `lifespan` at every startup,
  before the worker starts (also when background tasks are off).
- Job retry: only failed items (`status == "failed"`). For each: if its track is now `failed` → track `pending`, errors
  cleared, item `queued`, `attempts = 0`, `next_attempt_at` NULL, errors cleared. If its track is not failed any more
  (another job re-queued or finished it) → item `reused`. If its track was deleted (`track_id` NULL) → item stays
  `failed`. No failed item → 409 `nothing_to_retry`. Then `refresh_job`, commit, publish `job` (and `track` events),
  `worker.wake()`.

## Files

- `backend/src/betterspotify/worker.py`: retry handling in `process_item`'s error path; `recover() -> int` (number of
  items reset)
- `backend/src/betterspotify/main.py`: call `app.state.worker.recover()` in `lifespan` after the migration
- `backend/src/betterspotify/api/imports.py`: `POST /api/import/jobs/{id}/retry` (owner or admin, else 404
  `job_not_found`), returns `JobDetailOut`
- `backend/tests/test_worker_retries.py` (new): use `Worker(..., retry_delays=(0, 0))` via
  `app.state.worker.retry_delays = (0, 0)` so `run_until_idle` retries at once

## Acceptance criteria

- [ ] Two queued `network_error`s, then success → track `ready`, item `attempts == 3`, job `done`
- [ ] Three `unknown_error`s → item and track `failed` with `unknown_error`, `attempts == 3`
- [ ] `DownloadError("geo_blocked")` → failed after 1 attempt
- [ ] With `retry_delays=(10, 60)` and a fake clock or a check of the stored value: after the first transient error the
      item is `queued` with `next_attempt_at` ≈ now + 10 s, and `claim_next()` returns None until that time
- [ ] Recovery: an item left `downloading` (set directly in the DB) and its track become `queued`/`pending` after
      restarting the app (new `TestClient(app)` context), and the job is `running` or `queued` per the rules
- [ ] Retry endpoint: failed item → `queued`, attempts 0, job not finished any more; after `run_until_idle` with a working
      fake → `ready` and job `done`
- [ ] Retry without failed items → 409 `nothing_to_retry`; another user's job → 404 `job_not_found`
- [ ] Retry when the track was meanwhile made `ready` by another job → item `reused`, job `done`
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not retry permanent codes.
- No `time.sleep` in the worker for backoff: use `next_attempt_at`.

## Report

(written by the implementer)

## Review

(written by the reviewer)
