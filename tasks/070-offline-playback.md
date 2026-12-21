# 070 Offline downloads: playback

Status: open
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

- [ ] Track available → `src` is `/offline/audio/{youtube_id}.m4a`, also online; not available → `/api/tracks/…/stream?v=…`
- [ ] The playing track becomes available → no new `src`
- [ ] `error` on the offline URL at position 30000 → the id is no longer available, `src` is the stream URL, playback continues at
      30 s, `errorCount` stays 0
- [ ] Offline, queue [A, B, C] with A and C available: `ended` on A → index 2; with only A available and repeat off →
      index 1 and `waitingForNetwork` after the error; repeat all with only A available → A again
- [ ] Offline `playContext([A, B, C], 1, ctx)` with A and C available → queue [A, C]; with none available the old queue stays
- [ ] Online everything behaves as before (existing player tests pass unchanged)
- [ ] Restore offline: local state with queue [A, B], B available → queue [B], paused
- [ ] Offline a row of a track that is not downloaded is greyed out and does not play on tap, Enter or double click; a downloaded
      one has the "Downloaded" label (EN and DE)
- [ ] `scripts/check.sh` green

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

(written by the implementer)

## Review

(written by the reviewer)
