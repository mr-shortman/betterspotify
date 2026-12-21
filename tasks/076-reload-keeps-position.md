# 076 Keep the exact playback position through a page reload

Status: open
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

- [ ] `pagehide` (and `visibilitychange` to hidden) writes the current `positionMs` to localStorage immediately
      (test: set `positionMs`, dispatch `pagehide`, `readLocal` returns that position).
- [ ] The restored state keeps `isPlaying === false` (no auto-play).
- [ ] The 5 s throttle still applies to normal position writes (no regression to the existing throttle test).
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No automatic `play()` after restore (browser autoplay policy, SPEC §5).
- No new dependencies.

## Report

(written by the implementer)

## Review

(written by the reviewer)
