# 075 Fix player progress bar stuck at 100 %

Status: done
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

- [x] Natural end with repeat off on the last track leaves `positionMs === 0` and `durationMs === 0`; a subsequent
      `timeupdate` dispatched on the `ended` element with `currentTime === duration` does not set `positionMs` back.
- [x] After `next()`, a stale `timeupdate`/`durationchange` from the previous track (single-element path) does not
      overwrite the reset `positionMs === 0`; after the new track's `loadedmetadata`, `durationMs` is the new duration
      and `positionMs` stays 0 until a real `timeupdate`.
- [x] The new track's `loadedmetadata` still sets `durationMs` (no regression to the existing "sets position, duration
      and applies seeks" test).
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change the seek bar components (`PlayerBar`, `FullscreenPlayer`, `MiniPlayer`); fix the engine only.
- No auto-play or behaviour changes to `next()`/`ended()`.

## Report

(written by the implementer)

**Changed files**

- `frontend/src/player/engine.ts`: `handleTimeUpdate` now ignores events from an `ended` element and events at the end
  of a finite duration (`currentTime >= duration`), so a trailing/stale event cannot write back the position that a
  track change reset to 0. Added a `trackChangePending` flag, set when a new `src` is assigned on a track change and
  cleared by the new track's `loadedmetadata`; while it is set, `handleMetadata` ignores `durationchange` (the element
  still reports the previous track's duration on the single-element path).
- `frontend/src/player/engine.test.ts`: two regression tests — natural end on the last track with a trailing
  `timeupdate`, and stale `timeupdate`/`durationchange` after `next()` on the single-element path followed by the new
  track's `loadedmetadata` and a real `timeupdate`.

**Check commands**

- `scripts/check.sh`: green (backend format/lint/mypy/pytest green, frontend typecheck/tests/build green).
- backend `uv run pytest -q`: 556 passed.
- frontend `pnpm typecheck && pnpm test`: 47 files, 427 passed (incl. the 2 new engine tests).

**Acceptance criteria**

1. Met — test "keeps position and duration at zero after the last track ends and ignores trailing timeupdate": after
   `ended` with repeat off on the last track, `positionMs === 0`/`durationMs === 0`; the trailing `timeupdate` on the
   `ended` element (`currentTime === duration`) is ignored by the `audio.ended` guard.
2. Met — test "ignores stale timeupdate and durationchange after next on the single-element path": after `next()`, the
   stale `timeupdate` (`currentTime === duration`, old track) is ignored by the end-of-duration guard and the stale
   `durationchange` by the `trackChangePending` guard; the new `loadedmetadata` sets `durationMs` to the new duration;
   a real `timeupdate` afterwards sets `positionMs`.
3. Met — the existing "sets position, duration and applies seeks" test passes unchanged; `loadedmetadata` is never
   blocked (it clears `trackChangePending` and writes the duration).
4. Met — `scripts/check.sh` green.

**Deviations and open questions**

- The task suggested "ignore position/duration writes while a track change is pending until the new track's
  `loadedmetadata`". A blanket position block during pending would break legitimate updates in existing tests (e.g.
  "resets the broken-track count after playback progress" dispatches a real `timeupdate` after `next()` while
  metadata is still pending, and "preloads the next track once at 80 %" dispatches one right after the initial src
  assignment). Therefore the position guard uses the element's own state instead: `audio.ended`, or
  `currentTime >= duration` with a finite positive duration — exactly the "stuck at 100 %" cases from the Background.
  The pending flag guards only `durationchange`, which has no such element-state signal.
- `trackChangePending` is only set when a fresh `src` is assigned to the current element (track change without a
  matching preload); the preload-swap path needs no guard because the old element's events are already filtered by
  `currentTarget !== this.current`. `reload()` was left untouched (same track, `resumeAtMs` already blocks position
  writes there).

## Review

### Round 1 (DeepSeek, 2026-07-15)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 47 files / 427 passed

No findings.

- Acceptance 1: proven by "keeps position and duration at zero after the last track ends and ignores trailing timeupdate"; `handleTimeUpdate` returns early on `audio.ended`.
- Acceptance 2: proven by "ignores stale timeupdate and durationchange after next on the single-element path"; end-of-duration guard drops the stale `timeupdate`, `trackChangePending` drops the stale `durationchange`, new `loadedmetadata` sets the new duration and a real `timeupdate` sets position.
- Acceptance 3: existing "sets position, duration and applies seeks" test untouched and passing; `loadedmetadata` is never suppressed.
- Acceptance 4: `scripts/check.sh` green.
- Diff only touches the two named files, no test weakening, no new dependencies.
