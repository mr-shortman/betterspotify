# 017 Frontend: live updates from /api/events

Status: done
Depends on: 016, 009
Milestone: M1

## Goal

While logged in, the app listens to `/api/events` and keeps TanStack Query caches fresh: job progress updates in place,
track changes refresh every list that may show the track.

## Background

- SPEC appendix B "Events"; query key conventions in AGENTS.md.
- `job` event: update every cached `["jobs", scope]` list (replace the job with the same id or prepend it) and merge the
  fields into `["job", id]` if cached (keep its `items`).
- `job_item` event: in cached `["job", job_id]` replace the item with the same id.
- `track` event: invalidate (not refetch immediately) the prefixes `["tracks"]`, `["track", id]`, `["playlists"]`,
  `["playlist"]`, `["artists"]`, `["artist"]`, `["albums"]`, `["album"]`, `["likes"]`, `["history"]`, `["home"]`,
  `["search"]`, batched: collect events for 500 ms, then invalidate once.
- `EventSource` reconnects on its own. After 3 `error` events in a row without a successful message in between,
  invalidate `["me"]` (a 401 then sends the user to the login page through `AuthGate`).
- Pure logic in `applyServerEvent` so it is testable without `EventSource`.

## Files

- `frontend/src/events/applyServerEvent.ts` (new): `applyServerEvent(queryClient: QueryClient, event: ServerEvent,
  scheduleInvalidate: (keys: QueryKey[]) => void): void`
- `frontend/src/events/useServerEvents.ts` (new): opens `new EventSource("/api/events")` once, listens for `job`,
  `job_item`, `track` (`addEventListener` per type, `JSON.parse(e.data)`), closes on unmount; batching of invalidations
- `frontend/src/layout/AppLayout.tsx`: call `useServerEvents()`
- `frontend/src/events/applyServerEvent.test.ts` (new)

## Acceptance criteria

- [x] A `job` event for job 7 replaces job 7 in cached `["jobs", "mine"]` and keeps the other jobs and their order; an
      unknown job id is prepended
- [x] A `job` event merges into cached `["job", 7]` and keeps its `items`
- [x] A `job_item` event replaces the item with the same id in `["job", 7]`; nothing happens when `["job", 7]` is not
      cached
- [x] Two `track` events within 500 ms lead to one `invalidateQueries` round (fake timers) covering the prefixes above
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No polling as a replacement for SSE.
- Do not refetch everything on each event.

## Report

- Changed files:
  - `frontend/src/events/applyServerEvent.ts`: pure cache updates for `job`, `job_item` and `track` events.
  - `frontend/src/events/useServerEvents.ts`: `EventSource` lifecycle, 500 ms invalidation batching and 3-error `me` invalidation.
  - `frontend/src/layout/AppLayout.tsx`: calls `useServerEvents()`.
  - `frontend/src/events/applyServerEvent.test.ts`: unit and hook tests with fake event source and timers.
- Checks: `scripts/check.sh`: green (backend 253 passed, frontend 30 passed, build green).
- Acceptance criteria:
  - [x] A `job` event for job 7 replaces job 7 in cached `["jobs", "mine"]` and keeps the other jobs and their order; an unknown job id is prepended
  - [x] A `job` event merges into cached `["job", 7]` and keeps its `items`
  - [x] A `job_item` event replaces the item with the same id in `["job", 7]`; nothing happens when `["job", 7]` is not cached
  - [x] Two `track` events within 500 ms lead to one `invalidateQueries` round (fake timers) covering the prefixes above
  - [x] `scripts/check.sh` green
- Deviations: none.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 253 passed, frontend 30 passed
No findings.
