# 079 Live updates while downloading: track lists refresh without reload

Status: done
Depends on: –
Milestone: M6

## Goal

Newly downloaded (ready) tracks appear in the library, home, playlist, artist/album and search views without a reload,
driven by the SSE `track` events the worker already publishes.

## Background

`frontend/src/events/useServerEvents.ts` `scheduleInvalidate` calls `invalidateQueries` with `refetchType: "none"`.
That marks the affected queries stale but never refetches mounted queries, so the new track only shows after a reload
(remount). Change it to refetch active queries.

## Files

- `frontend/src/events/useServerEvents.ts`: `refetchType: "none"` → `refetchType: "active"`.
- `frontend/src/events/applyServerEvent.test.ts`: update the batching test to assert the call uses
  `refetchType: "active"`.

## Acceptance criteria

- [x] The `invalidateQueries` call for track events passes `refetchType: "active"`.
- [x] The existing "batches track invalidations for 500 ms into one invalidateQueries call" test is updated and still
      green (assert `isInvalidated` and the `refetchType` value).
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change the batching (500 ms) or the invalidation key set in `applyServerEvent.ts`.
- Do not change the backend worker/events.

## Report

- `frontend/src/events/useServerEvents.ts`: changed batched `invalidateQueries` from `refetchType: "none"` to `refetchType: "active"` so active track lists refetch live.
- `frontend/src/events/applyServerEvent.test.ts`: asserted the batched track invalidation call uses `refetchType: "active"` while retaining the `isInvalidated` assertions.
- `tasks/079-live-download-updates.md`: updated status, acceptance criteria, and report.

- `scripts/check.sh`: green, backend 555 passed (1 deselected), frontend 47 files / 430 tests passed, typecheck and build passed.
- Acceptance criteria:
  - `invalidateQueries` passes `refetchType: "active"` for track events: met.
  - Batching test updated and green, asserting `isInvalidated` and `refetchType`: met.
  - `scripts/check.sh` green: met.
- Deviations: none. Open questions: none.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, frontend 47 files / 430 tests passed, typecheck and build passed
No findings. `refetchType: "none"` is changed to `"active"` in the batched `invalidateQueries` call, batching and key set are unchanged, and the batching test asserts both `refetchType: "active"` and the existing `isInvalidated` expectations.
