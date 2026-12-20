# 036 Frontend: remember playback state, record plays, volume normalization

Status: done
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

- [x] `effectiveVolume(1, -6, true)` ≈ 0.501; `effectiveVolume(0.5, 3, true)` = 0.5; `effectiveVolume(1, -6, false)` = 1
- [x] `chooseNewer` picks the newer `updated_at` and handles either side being null
- [x] Restore: queue ids `[3, 9, 4]` with index 2 where 9 no longer exists → queue `[3, 4]`, index 1, paused
- [x] `PlayTracker`: 200 s track posts after 30 s of playing, not before; 40 s track posts at 20 s; a seek jump of 60 s
      counts as nothing; only one post per play; restarting via repeat-one starts a new play
- [x] While playing, `PUT /api/player-state` is sent every 15 s (fake timers) and on pause
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not start playback automatically after restoring.
- No "continue on another device" UI (out of scope).

## Report

(written by the implementer)

**Changed files**

- `frontend/src/player/normalization.ts` (new): `effectiveVolume` plus a small zustand store `useNormalization`
  holding `me.normalize_volume` so the engine can re-apply the volume when the setting changes.
- `frontend/src/player/history.ts` (new): pure `PlayTracker` (listened time per play, threshold `min(30000,
  durationMs / 2)`, seek steps > 2 s not counted, one post per play) and `usePlayHistory()` which feeds it from the
  player store and posts `POST /api/history` once per play; a new play starts on track change or when the position
  drops to 0 (repeat-one / previous restart).
- `frontend/src/player/persistence.ts` (new): `toPlayerState`, `chooseNewer`, `readLocal`/`writeLocal`
  (`bs.player.<userId>`, try/catch), `restorePlayerState` (newer of local/server, fetch `GET /api/tracks?ids=…`,
  drop missing ids, adjust and clamp index, restore paused, never overwrite a running playback) and the
  `usePlayerPersistence(userId)` hook (local write on every relevant change, position throttled to 5 s; `PUT`
  every 15 s while playing, debounced 1 s on pause and track change).
- `frontend/src/player/engine.ts`: volume via `effectiveVolume` (reacts to volume, track and normalization-setting
  changes); seeks once to the restored position after `loadedmetadata`.
- `frontend/src/layout/AppLayout.tsx`: mounts `usePlayerPersistence(me.data?.id ?? null)` and `usePlayHistory()`;
  syncs `me.normalize_volume` into `useNormalization`.
- `frontend/src/player/normalization.test.ts` (new), `frontend/src/player/history.test.tsx` (new),
  `frontend/src/player/persistence.test.tsx` (new): tests for the acceptance criteria.
- `frontend/src/player/engine.test.ts`: two added tests (restored-position seek, normalized volume) and an
  `overrides` parameter on the local `track()` helper; existing tests untouched.

**Check commands**

- `scripts/check.sh`: green — backend ruff/mypy/pytest pass (backend untouched), frontend typecheck, 205 tests
  (26 files) and build pass.

**Acceptance criteria**

- `effectiveVolume` values: met — `normalization.test.ts` (0.501 ≈ 10^(-6/20), quiet tracks unchanged, off → raw).
- `chooseNewer`: met — newer wins, both-null → null, one null → the other, null `updated_at` → the other side.
- Restore: met — `[3, 9, 4]` index 2 with 9 gone → queue `[3, 4]`, index 1, paused (test via `restorePlayerState`
  with mocked fetch).
- `PlayTracker`: met — 200 s track posts at 30 s (not at 29 s), 40 s track posts at 20 s, 60 s jump counts as
  nothing, one post per play, repeat-one restart (`onTrackStart` again) starts a new play; hook tests cover the
  store wiring including the restart via position drop.
- `PUT` every 15 s while playing and on pause: met — fake-timer test counts 1 push on track change (debounce),
  1 at the 15 s interval, 1 on pause; no push while nothing plays.
- `scripts/check.sh`: green.

**Deviations and open questions**

- Test file extensions: the task named `persistence.test.ts` and `history.test.ts`, but both contain JSX component
  tests, so they are `.tsx` (the vitest include pattern covers both).
- `engine.test.ts` is not in the Files list but got two added tests for the engine changes (restore seek,
  normalized volume); purely additive.
- `store.ts` was not touched: the normalization setting lives in its own zustand store inside `normalization.ts`
  (`useNormalization`), which the engine subscribes to, so volume is re-applied on setting changes without
  changing the player store shape.
- The `PUT /api/player-state` answer is deliberately not applied to the store or localStorage while playing;
  a newer state from another device is picked up at the next startup via `chooseNewer` (per the task: "only on
  the next startup").
- A new play is detected when the position drops to 0 on the same track. At store level a repeat-one restart and a
  user seek back to 0 are indistinguishable, so both start a new play; forward seeks and mid-track backward seeks
  do not reset or inflate the counted time.
- Pushes are skipped while the queue is empty, so an empty session cannot wipe a stored state on another device.
- The `ids` union (queue ∪ original_queue) is capped at 1000 (appendix B limit); ids beyond that are dropped from
  the restored queue like deleted tracks.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 339 passed, frontend 205 passed (26 files), build green
No findings. All acceptance criteria are met and covered by tests; the reported deviations (`.tsx` test files, additive engine tests, normalization setting store, lenient PUT response handling) are acceptable.
