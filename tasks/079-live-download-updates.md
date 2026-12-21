# 079 Live updates while downloading: track lists refresh without reload

Status: open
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

- [ ] The `invalidateQueries` call for track events passes `refetchType: "active"`.
- [ ] The existing "batches track invalidations for 500 ms into one invalidateQueries call" test is updated and still
      green (assert `isInvalidated` and the `refetchType` value).
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change the batching (500 ms) or the invalidation key set in `applyServerEvent.ts`.
- Do not change the backend worker/events.

## Report

(written by the implementer)

## Review

(written by the reviewer)
