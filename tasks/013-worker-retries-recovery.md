# 013 Retries, restart recovery and job retry

Status: done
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

- [x] Two queued `network_error`s, then success → track `ready`, item `attempts == 3`, job `done`
- [x] Three `unknown_error`s → item and track `failed` with `unknown_error`, `attempts == 3`
- [x] `DownloadError("geo_blocked")` → failed after 1 attempt
- [x] With `retry_delays=(10, 60)` and a fake clock or a check of the stored value: after the first transient error the
      item is `queued` with `next_attempt_at` ≈ now + 10 s, and `claim_next()` returns None until that time
- [x] Recovery: an item left `downloading` (set directly in the DB) and its track become `queued`/`pending` after
      restarting the app (new `TestClient(app)` context), and the job is `running` or `queued` per the rules
- [x] Retry endpoint: failed item → `queued`, attempts 0, job not finished any more; after `run_until_idle` with a working
      fake → `ready` and job `done`
- [x] Retry without failed items → 409 `nothing_to_retry`; another user's job → 404 `job_not_found`
- [x] Retry when the track was meanwhile made `ready` by another job → item `reused`, job `done`
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not retry permanent codes.
- No `time.sleep` in the worker for backoff: use `next_attempt_at`.

## Report

(written by the implementer)

**Changed files**

- `backend/src/betterspotify/worker.py`: transient errors (`TRANSIENT_CODES`, unexpected exceptions count as
  `unknown_error`) re-queue the item while `attempts < 3` with `next_attempt_at = now + retry_delays[attempts - 1]`,
  keeping the item's `error_code`/`error` for display and putting the track back to `pending` (publishing `job_item`
  and `track`); permanent codes still fail at once. New `recover() -> int` resets `downloading`/`processing` items to
  `queued` (attempts unchanged, `next_attempt_at` NULL, progress 0), their tracks to `pending`, and refreshes the
  affected jobs. `wake()` now suppresses `RuntimeError` from a closed loop (see deviations).
- `backend/src/betterspotify/main.py`: `lifespan` calls `app.state.worker.recover()` right after the migration, so it
  also runs when background tasks are off.
- `backend/src/betterspotify/api/imports.py`: `POST /api/import/jobs/{id}/retry` (owner or admin, else 404
  `job_not_found`): failed items whose track is `failed` go back to `pending`/`queued` with attempts 0, errors cleared;
  items whose track is no longer failed become `reused`; items with a deleted track stay `failed`; no failed item →
  409 `nothing_to_retry`. Then `refresh_job`, commit, publish `job` and `track` events, `worker.wake()`.
- `backend/tests/test_worker_retries.py`: new, 10 tests covering every acceptance criterion plus the deleted-track case.

**Check commands**

- `scripts/check.sh`: green — backend 220 passed, 1 deselected (network), frontend 5 passed, typecheck and build ok.

**Acceptance criteria** — all met (checked off above):

1. `test_transient_errors_are_retried_until_success`: two `network_error`s then success → track `ready`, `attempts == 3`,
   job `done`, download called 3 times.
2. `test_transient_errors_exhaust_attempts_and_fail`: three `unknown_error`s → item and track `failed` with
   `unknown_error`, `attempts == 3`.
3. `test_permanent_error_fails_after_one_attempt`: `geo_blocked` → failed after 1 attempt (default delays untouched).
4. `test_transient_error_schedules_backoff_and_blocks_claim`: with `(10, 60)` the stored `next_attempt_at` ≈ now + 10 s,
   `claim_next()` is None until the time passes (then it claims), and after the second transient error the delay is
   ≈ now + 60 s; the item keeps `error_code`/`error` while queued and the track is `pending`.
5. `test_recovery_resets_interrupted_items`: items left `downloading`/`processing` in the DB become `queued`/`pending`
   after a new `TestClient(app)` context (attempts unchanged, `next_attempt_at` NULL, progress 0); the single-item job
   is `queued` and the job with a finished plus re-queued item is `running` per the appendix A rules.
6. `test_retry_requeues_failed_items`: failed item → `queued`, attempts 0, errors cleared, job not finished
   (`finished_at` None); after `run_until_idle` with the working fake → track `ready`, item `done`, job `done`.
7. `test_retry_without_failed_items_is_409` and `test_retry_on_another_users_job_is_404`.
8. `test_retry_reuses_track_finished_by_another_job`: track `ready` via a second job → item `reused`, job `done`.

Extra: `test_retry_keeps_failed_item_when_track_was_deleted` covers the task's deleted-track rule (item stays `failed`,
job stays `failed`).

**Deviations and open questions**

- `Worker.wake()` now wraps `call_soon_threadsafe` in `contextlib.suppress(RuntimeError)`: tests (and any caller) that
  ran `run_until_idle` through `asyncio.run` leave a closed loop bound, so the retry endpoint's `wake()` would raise a
  500. This matches `EventBus.publish`, which is documented as "never raises"; in production the bound loop is the
  app's long-lived one.
- The worker retry path does not call `refresh_job` or publish a `job` event, as the task lists only `job_item` and
  `track` events there; the job stays active (`running`) until the next claim or completion. It also does not reset
  `item.progress` (the task lists it only for recovery; `claim_next` resets it to 0 on the next claim).
- In the worker retry path the track's `error_code`/`error` are left untouched (the task names only the status change
  back to `pending`; the retry endpoint explicitly clears errors, the worker path does not). Tracks reach the worker
  path without errors in the normal flow anyway.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 220 passed (1 deselected), frontend 5 passed

No findings. All acceptance criteria are met and covered by tests.
