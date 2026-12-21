# 065 Stream URL changes when the source is replaced

Status: open
Depends on: 064
Milestone: M5

## Goal

After "Replace source" every device plays the new audio, not the old file from the browser cache.

## Background

- SPEC §5 "Streaming". `GET /api/tracks/{id}/stream` is `immutable` for a year, but `POST /api/tracks/{id}/source` (task 057)
  gives the same track id a new file. The client therefore adds `?v={youtube_id}`; the backend ignores it (no backend
  change).
- `queue.ts`: new `trackUrl(track: Track): string` → `/api/tracks/{id}/stream?v={youtube_id}`. `streamUrl(trackId)` stays and is
  used by it.
- Engine: use `trackUrl` for `current` and `preload`. Detect a track change by the **track id**, not by the URL (`lastTrackId`
  replaces that use of `lastUrl`): from task 070 on, the URL of a playing track can change without a track change, which must
  not restart it. The "same track again" rule of task 063 uses the track id too.
- Queue entries are copies of the track. When a `track` event arrives with status `ready` and a `youtube_id` that differs from
  the queued one, replace it: new store action `updateSource(trackId: number, youtubeId: string)`, which maps `queue` and
  `originalQueue` and changes nothing else (same arrays when nothing matches). `useServerEvents.onTrack` calls it.

## Files

- `frontend/src/player/queue.ts`, `frontend/src/player/engine.ts`, `frontend/src/player/store.ts`,
  `frontend/src/events/useServerEvents.ts`
- `frontend/src/player/engine.test.ts`: the URL assertions get `?v=…` (e.g. `/api/tracks/1/stream?v=vid00000001`), nothing else
  in them changes; new cases
- `frontend/src/player/store.test.ts`, `frontend/src/events/applyServerEvent.test.ts` (tests `useServerEvents` too): new cases

## Acceptance criteria

- [ ] `trackUrl` of track 7 with `youtube_id` `dQw4w9WgXcQ` → `/api/tracks/7/stream?v=dQw4w9WgXcQ`
- [ ] Preload and swap still work: after `next()` no new `src` is assigned
- [ ] `updateSource(2, "newid000001")` on queue `[1, 2]`: entry 2 has the new id, index and position stay, the playing element
      gets no new `src`, not even when the updated track is the current one
- [ ] A `track` event `{id: 2, youtube_id: "newid000001", status: "ready"}` updates the queue; the same event with status
      `pending` does not
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No backend change; the cache header stays.

## Report

(written by the implementer)

## Review

(written by the reviewer)
