# 070 Offline downloads: playback

Status: done
Depends on: 067, 069
Milestone: M5

## Goal

Downloaded tracks play from the device, with or without a connection. Without one, tracks that are not downloaded are greyed out
and skipped, and the last queue is restored.

## Background

- SPEC §5.1 "Playback". `src` must be set synchronously (iOS, task 063), so the engine decides with the in-memory set
  `useOffline.getState().available` and never awaits the cache.
- `offline/playable.ts` (new):
  - `sourceUrl(track): string` → `offlineAudioUrl` when available, else `trackUrl`
  - `isPlayable(track): boolean` → status `ready` and (`useConnection` online or available)
  - `usePlayable(track): boolean` → the same as a hook (selectors on both stores)
  - `offlineTracks(ids: number[]): Track[]` → from the stored sources, only available ones, in the order of `ids`
- Engine:
  - `sourceUrl` instead of `trackUrl` for `current` and `preload`. A track that becomes available while it plays is not
    restarted (the change detection uses the track id, task 065).
  - `error` on an `/offline/audio/` URL (file deleted by the system, or no service worker): remove the id from `available`
    (new store action `markMissing(youtubeId)`), then `reload()` (task 064), which now uses the network URL at the same
    position. This does not count as a broken track.
  - `error` on a network URL and the probe says offline: when `nextPlayable` (below) finds a downloaded track → `next()`; else wait
    as in task 064.
- Store:
  - `nextPlayable(state): number | null` in `offline/playable.ts`: online → `nextIndex(...)`. Offline → walk on from
    `nextIndex` (respecting repeat, at most `queue.length` steps) to the first playable track; none → `nextIndex(...)` (the
    player then waits).
  - `next()`, `ended()` and the engine's preload use it. `previous()` stays.
  - `playContext`: the queue is `tracks.filter(isPlayable)` instead of `readyOnly(tracks)`. Offline and nothing playable → change
    nothing. `playNext`/`addToQueue` stay.
- `restorePlayerState`: when the tracks request fails, use `offlineTracks(ids)`; empty → return as today. `loadOffline` must be
  finished before: export `waitForOffline(): Promise<void>` from `offline/sync.ts`
  (resolves after `loadOffline`, at once without support) and await it only in this error path.
- `TrackRow`: use `usePlayable(track)` instead of `ready` for opacity, play button, tap, double click and Enter; the
  status/duration cell still uses `ready`. Downloaded tracks show the icon `CircleArrowDown` (size 12, `text-accent`) before
  the artist with the accessible label EN "Downloaded" / DE "Heruntergeladen".
- `PlaylistPage`: "Play"/"Shuffle" are disabled and `shufflePlay` filters by playable instead of `ready` (subscribe to both
  stores so the buttons update).

## Files

- New: `frontend/src/offline/playable.ts`, `frontend/src/offline/playback.test.tsx`
- `frontend/src/offline/store.ts`, `frontend/src/offline/sync.ts`, `frontend/src/player/engine.ts`,
  `frontend/src/player/store.ts`, `frontend/src/player/persistence.ts`, `frontend/src/tracks/TrackTable.tsx`,
  `frontend/src/playlists/PlaylistPage.tsx`

## Acceptance criteria

- [x] Track available → `src` is `/offline/audio/{youtube_id}.m4a`, also online; not available → `/api/tracks/…/stream?v=…`
- [x] The playing track becomes available → no new `src`
- [x] `error` on the offline URL at position 30000 → the id is no longer available, `src` is the stream URL, playback continues at
      30 s, `errorCount` stays 0
- [x] Offline, queue [A, B, C] with A and C available: `ended` on A → index 2; with only A available and repeat off →
      index 1 and `waitingForNetwork` after the error; repeat all with only A available → A again
- [x] Offline `playContext([A, B, C], 1, ctx)` with A and C available → queue [A, C]; with none available the old queue stays
- [x] Online everything behaves as before (existing player tests pass unchanged)
- [x] Restore offline: local state with queue [A, B], B available → queue [B], paused
- [x] Offline a row of a track that is not downloaded is greyed out and does not play on tap, Enter or double click; a downloaded
      one has the "Downloaded" label (EN and DE)
- [x] `scripts/check.sh` green

## Manual check (human, after the merge and task 071, not part of "done")

iPhone and Android, installed app: download a playlist, airplane mode, close and reopen the app, play and seek, lock the screen
for 3 tracks.

## Check commands

```sh
scripts/check.sh
```

## Do not

- No `await` and no `caches` access between a track change and `play()`.
- Do not count plays made offline later (SPEC §5.1).

## Report

Changed files:
- `frontend/src/offline/playable.ts`: new offline-aware helpers (`sourceUrl`, `isPlayable`, `usePlayable`, `offlineTracks`, `nextPlayable`).
- `frontend/src/offline/playback.test.tsx`: tests for source selection, offline errors, skipping, `playContext`, restore, TrackTable labels and blocking.
- `frontend/src/offline/store.ts`: added `markMissing(youtubeId)` action removing the id from `available` and `bytes`.
- `frontend/src/offline/sync.ts`: wrapped `loadOffline` and exported `waitForOffline()` resolving after the latest load.
- `frontend/src/player/engine.ts`: uses `sourceUrl`/`nextPlayable`, recovers from offline-URL errors via `markMissing` + `reload`, and skips to downloaded tracks on network errors while offline.
- `frontend/src/player/store.ts`: `playContext` filters by `isPlayable` (no-op offline when none), `next`/`ended` use `nextPlayable`.
- `frontend/src/player/persistence.ts`: restores downloaded queued tracks from offline sources when the tracks request fails, after `waitForOffline()`.
- `frontend/src/tracks/TrackTable.tsx`: uses `usePlayable` for row playback/opacity/play button and shows the localized `CircleArrowDown` "Downloaded" label.
- `frontend/src/playlists/PlaylistPage.tsx`: Play/Shuffle disabled state and shuffle use playability, subscribed to connection and offline stores.
- `frontend/src/events/applyServerEvent.test.ts`: resets `useConnection` online state after each test (see deviations).

Checks:
- `scripts/check.sh`: green, backend 555 passed (1 deselected), frontend 379 passed, build green.

Acceptance criteria:
- [x] Track available → `src` is `/offline/audio/{youtube_id}.m4a`, also online; not available → `/api/tracks/…/stream?v=…` — met.
- [x] The playing track becomes available → no new `src` — met.
- [x] `error` on the offline URL at position 30000 → id no longer available, `src` stream URL, continues at 30 s, `errorCount` stays 0 — met.
- [x] Offline queue [A, B, C] with A and C available: `ended` on A → index 2; only A + repeat off → index 1 and `waitingForNetwork` after error; repeat all only A → A again — met.
- [x] Offline `playContext([A, B, C], 1, ctx)` with A and C available → queue [A, C]; none available keeps old queue — met.
- [x] Online behaves as before; existing player tests pass — met.
- [x] Restore offline: local state queue [A, B], B available → queue [B], paused — met.
- [x] Offline non-downloaded row greyed out and does not play on tap, Enter or double click; downloaded row has "Downloaded" label in EN and DE — met.
- [x] `scripts/check.sh` green — met.

Deviations / notes:
- `frontend/src/events/applyServerEvent.test.ts` is outside the task file list: an earlier test leaves `useConnection.online` false after the health probe fails, which made the existing queue tests fail once `playContext` filters by `isPlayable`. Added a reset to `useConnection` in that file's `afterEach`; no assertions were weakened.
- `markMissing` also drops the stored byte size for the missing file, so the used-space display stays consistent.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 388 passed, build green
No findings.
