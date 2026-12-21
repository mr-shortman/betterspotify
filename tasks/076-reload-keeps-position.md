# 076 Keep the exact playback position through a page reload

Status: done
Depends on: –
Milestone: M6

## Goal

A page reload (F5, PWA refresh) no longer loses playback position: the restored track resumes paused exactly where it
left off, instead of jumping back up to 5 s.

## Background

Playback state is persisted in `frontend/src/player/persistence.ts`: localStorage on structural changes and on position
changes at most every 5 s (`POSITION_WRITE_MS`), the server every 15 s. On a sudden reload the last up-to-5 s of
position is lost. The browser destroys the `<audio>` element on reload and blocks autoplay without a user gesture, so
playback cannot continue automatically (SPEC §5: "Playback never starts automatically"); the smooth solution is to
flush the exact position on `pagehide`/`visibilitychange` (hidden) and restore it precisely.

## Files

- `frontend/src/player/persistence.ts`: inside `usePlayerPersistence`, add a `pagehide` listener and a
  `visibilitychange` (hidden) listener that call `writeLocal` immediately with the current `toPlayerState(...)` and a
  fresh `updated_at`, bypassing the 5 s throttle.
- `frontend/src/player/persistence.test.tsx`: new tests.

## Acceptance criteria

- [x] `pagehide` (and `visibilitychange` to hidden) writes the current `positionMs` to localStorage immediately
      (test: set `positionMs`, dispatch `pagehide`, `readLocal` returns that position).
- [x] The restored state keeps `isPlaying === false` (no auto-play).
- [x] The 5 s throttle still applies to normal position writes (no regression to the existing throttle test).
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No automatic `play()` after restore (browser autoplay policy, SPEC §5).
- No new dependencies.

## Report

(written by the implementer)

### Changed files

- `frontend/src/player/persistence.ts`: `usePlayerPersistence` now registers a `pagehide` listener and a
  `visibilitychange` listener (fires only when `document.visibilityState === "hidden"`) that call `writeLocal`
  immediately with the current `toPlayerState(...)` and a fresh `updated_at`, bypassing the 5 s throttle; both are
  removed on cleanup. The flush skips an empty queue so a stale local copy is never overwritten with nothing.
- `frontend/src/player/persistence.test.tsx`: three new tests — `pagehide` flush, `visibilitychange` (hidden) flush,
  and a reload round-trip (flush, unmount, `resetPlayer`, `restorePlayerState` → exact position, paused).

### Check commands

- `scripts/check.sh`: green — backend 555 passed / 1 deselected, mypy and ruff clean, frontend typecheck, 430 tests
  passed, build ok.

### Acceptance criteria

- `pagehide`/`visibilitychange`-hidden writes the position immediately: met — new tests dispatch the events right
  after a throttled `setPosition` and `readLocal` returns the flushed position.
- Restored state keeps `isPlaying === false`: met — `applyRestoredState` is unchanged and the round-trip test
  asserts `isPlaying === false` after restore (also covered by the existing restore tests).
- 5 s throttle unchanged: met — the existing "writes the position to localStorage at most every 5 s" test still
  passes; the flush listeners do not alter the throttled subscription path.
- `scripts/check.sh` green: met (see above).

### Deviations and open questions

- None. The flush also refreshes `lastLocalWrite` so a throttled position write right after the flush is not
  duplicated within the 5 s window.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed / 1 deselected, frontend 430 passed, build ok
No findings. All acceptance criteria are met and covered by tests: `pagehide` and `visibilitychange` (hidden) flush the exact position past the 5 s throttle, restore stays paused, the existing throttle test still passes, and the diff stays within the named files without new dependencies.
