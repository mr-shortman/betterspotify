# 075 Fix player progress bar stuck at 100 %

Status: open
Depends on: –
Milestone: M6

## Goal

After pressing next/previous or when a track ends naturally, the seek bar resets to 0 and shows the new track's
duration immediately. It never stays at 100 % (the previous track's end) from stale media events.

## Background

`frontend/src/player/engine.ts` writes `positionMs`/`durationMs` to the store from `timeupdate`,
`loadedmetadata` and `durationchange` events. The store's `next()`/`previous()`/`ended()` reset both to 0, but a stale
event from the previous media can fire afterwards and write the old track's end position/duration back, leaving the bar
at 100 %. Two known triggers:

- A `timeupdate` fires on an element whose `currentTime` is still at its `duration` (the old track, or a trailing event
  after `ended`), overwriting the reset `positionMs`.
- During a track change on the single-element (iOS) path, the same `<audio>` element briefly still reports the old
  track's values before the new `src` metadata has loaded.

Fix: guard the handlers so only events belonging to the *current* track/URL update position/duration, and never write
position from an `ended` element. Keep the new track's `loadedmetadata`/`durationchange` working (they set the new
duration). The `FakeAudio` in `engine.test.ts` (`currentTarget` per element, `dispatch`) is the test harness.

## Files

- `frontend/src/player/engine.ts`: guard `handleTimeUpdate` and `handleMetadata` against stale events (e.g. ignore
  `timeupdate` when `audio.ended`; ignore position/duration writes while a track change is pending until the new
  track's `loadedmetadata`).
- `frontend/src/player/engine.test.ts`: regression tests below.

## Acceptance criteria

- [ ] Natural end with repeat off on the last track leaves `positionMs === 0` and `durationMs === 0`; a subsequent
      `timeupdate` dispatched on the `ended` element with `currentTime === duration` does not set `positionMs` back.
- [ ] After `next()`, a stale `timeupdate`/`durationchange` from the previous track (single-element path) does not
      overwrite the reset `positionMs === 0`; after the new track's `loadedmetadata`, `durationMs` is the new duration
      and `positionMs` stays 0 until a real `timeupdate`.
- [ ] The new track's `loadedmetadata` still sets `durationMs` (no regression to the existing "sets position, duration
      and applies seeks" test).
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change the seek bar components (`PlayerBar`, `FullscreenPlayer`, `MiniPlayer`); fix the engine only.
- No auto-play or behaviour changes to `next()`/`ended()`.

## Report

(written by the implementer)

## Review

(written by the reviewer)
