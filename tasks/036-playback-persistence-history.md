# 036 Frontend: remember playback state, record plays, volume normalization

Status: open
Depends on: 035, 030
Milestone: M2

## Goal

Queue, position and modes survive reloads and move between devices (newest wins), plays are recorded once they reach
30 s or 50 %, and louder tracks are turned down when normalization is on.

## Background

- SPEC §4 (play counting), §5 (remember playback state, normalization), appendix B `player-state`, `history`,
  `PlayerState`.
- Serialize: `toPlayerState(store) → PlayerState` with ids; `updated_at` = the time of the last change (ISO).
- Local: `localStorage["bs.player.<userId>"] = JSON.stringify({state, updated_at})` on every relevant change (queue,
  index, modes, volume; position at most every 5 s), wrapped in try/catch.
- Server: `PUT /api/player-state` every 15 s while playing and immediately on pause and on track change (debounced
  1 s). Use the answer's `updated_at`; if the server answer holds a newer state from another device, do **not** apply it
  while playing (only on the next startup).
- Startup (once after login, before the user plays anything): read local and `GET /api/player-state`; take the one with
  the newer `updated_at`; fetch tracks with `GET /api/tracks?ids=…` (queue ∪ original_queue, unique), drop ids that no
  longer exist (adjust `index`, clamp), restore paused at `position_ms` (the engine seeks once metadata is loaded).
- History: count listened time only while actually playing (sum of `timeupdate` deltas ≤ 2 s each, so seeking does not
  count). When it reaches `min(30000, durationMs / 2)` → `POST /api/history {track_id, played_ms}` once for this play.
  A new play starts on track change or when a repeated track restarts.
- Normalization: `effectiveVolume(volume, gainDb, enabled) = volume × 10^(min(gainDb ?? 0, 0) / 20)` when enabled, else
  `volume`; `enabled` = `me.normalize_volume`. The engine sets `audio.volume` to it whenever volume, track or setting
  changes. (On iOS `volume` is read-only; nothing to do.)

## Files

- `frontend/src/player/persistence.ts` (new): `toPlayerState`, `chooseNewer(local, server)`, `restorePlayerState()`,
  `usePlayerPersistence(userId)` hook
- `frontend/src/player/history.ts` (new): `class PlayTracker` (pure: `onTime(ms)`, `onTrackStart(trackId, durationMs)`,
  returns a play to post once) and `usePlayHistory()`
- `frontend/src/player/normalization.ts` (new): `effectiveVolume`
- `frontend/src/player/engine.ts`: use `effectiveVolume`; seek to the restored position after `loadedmetadata`
- `frontend/src/layout/AppLayout.tsx`: mount `usePlayerPersistence(me.id)` and `usePlayHistory()`
- `frontend/src/player/persistence.test.ts`, `frontend/src/player/history.test.ts`,
  `frontend/src/player/normalization.test.ts` (new)

## Acceptance criteria

- [ ] `effectiveVolume(1, -6, true)` ≈ 0.501; `effectiveVolume(0.5, 3, true)` = 0.5; `effectiveVolume(1, -6, false)` = 1
- [ ] `chooseNewer` picks the newer `updated_at` and handles either side being null
- [ ] Restore: queue ids `[3, 9, 4]` with index 2 where 9 no longer exists → queue `[3, 4]`, index 1, paused
- [ ] `PlayTracker`: 200 s track posts after 30 s of playing, not before; 40 s track posts at 20 s; a seek jump of 60 s
      counts as nothing; only one post per play; restarting via repeat-one starts a new play
- [ ] While playing, `PUT /api/player-state` is sent every 15 s (fake timers) and on pause
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not start playback automatically after restoring.
- No "continue on another device" UI (out of scope).

## Report

(written by the implementer)

## Review

(written by the reviewer)
