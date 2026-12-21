# 063 Player on iOS: one audio element, lock screen buttons, pause from outside

Status: done
Depends on: –
Milestone: M5

## Goal

On an iPhone the music continues at a track change, the lock screen shows previous/next instead of ±10 s, and the play
button is right after a phone call or unplugged headphones. A queue with the same track twice and "repeat all" with one
track keep playing on every platform.

## Background

- SPEC §5 (Preload, Pause from outside, Media Session API).
- **One element on iOS:** iOS allows `play()` without a tap only on an element that a tap started before. The engine swaps
  between two elements, so the second one is blocked. On iOS the engine creates only `current`, never preloads, and a track
  change always sets `current.src`. This must stay synchronous inside the `ended` handler (no `await`, no timer before
  `play()`), otherwise iOS blocks it in the background.
- **Rejected `play()`:** today every rejection sets `isPlaying = false`. Setting a new `src` while `play()` is pending
  rejects the old promise with `AbortError`, so quick "next" presses pause the player. New rule: ignore rejections whose
  `error.name` is `"AbortError"` or `"NotSupportedError"` (the `error` event handles that one); every other rejection sets
  `isPlaying = false`.
- **Pause from outside:** the engine listens to two more events (both elements, only acting for `event.currentTarget ===
  this.current`):
  - `pause`: if `current.paused && !current.ended && isPlaying` in the store → `usePlayer.getState().pause()`. (At the end
    of a track browsers fire `pause` before `ended`; `ended` is already true then. An old event after a quick pause/play is
    ignored because `paused` is false again.)
  - `playing`: if `!current.paused && !isPlaying` in the store → `usePlayer.getState().play()`.
- **Same track again:** the engine detects a track change by the URL, so when `ended()` moves to an entry with the same track
  (track queued twice, or repeat all with one track) nothing plays. In `handleEnded` remember `lastUrl` before calling
  `ended()`; if afterwards the store is still playing and `lastUrl` is unchanged, set `current.currentTime = 0` and call
  `startPlay()`. This replaces the special case for repeat one.
- **Lock screen:** iOS shows ±10 s buttons instead of previous/next as soon as `seekbackward`/`seekforward` handlers exist.
  Do not register these two on iOS.
- iPadOS reports itself as a Mac; it is recognized by its touch points.

## Files

- `frontend/src/lib/platform.ts` (new):
  `isIos(nav: Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints"> = navigator): boolean` → user agent matches
  `/iPhone|iPad|iPod/`, or `platform === "MacIntel" && maxTouchPoints > 1`
- `frontend/src/player/engine.ts`: `constructor(createAudio: AudioFactory = () => new Audio(), options: { singleElement:
  boolean } = { singleElement: isIos() })`; `preload: HTMLAudioElement | null`; the events above
- `frontend/src/player/mediaSession.ts`: `useMediaSession(ios: boolean = isIos())`
- `frontend/src/lib/platform.test.ts` (new), `frontend/src/player/engine.test.ts`,
  `frontend/src/player/mediaSession.test.ts`: new cases; add `paused` and `ended` to `FakeAudio` (`play()` sets `paused =
  false`, `pause()` sets it to true)

## Acceptance criteria

- [x] `isIos` is true for an iPhone user agent and for `{platform: "MacIntel", maxTouchPoints: 5}`; false for
      `{platform: "MacIntel", maxTouchPoints: 0}`, Android and Windows
- [x] Engine with `singleElement: true`: the factory is called once; at 80 % no second source is loaded; dispatching
      `ended` sets `src` to the next track and calls `play()` on the same element before `dispatch` returns
- [x] Engine with `singleElement: false`: the existing preload/swap tests pass unchanged
- [x] `play()` rejected with a `DOMException` named `AbortError` or `NotSupportedError` leaves `isPlaying` true; one named
      `NotAllowedError` sets it to false
- [x] `pause` event with `paused = true`, `ended = false` while playing → `isPlaying` false; with `ended = true` → stays
      true; a `pause` event of the other element → stays true
- [x] `playing` event with `paused = false` while the store is paused → `isPlaying` true
- [x] Queue `[A, A]`: `ended` on the first → index 1, `currentTime` 0, `play()` called again; queue `[A]` with repeat all →
      the same with index 0
- [x] `useMediaSession(true)` registers no `seekbackward`/`seekforward` handler but all others; `useMediaSession(false)`
      registers all
- [x] `scripts/check.sh` green

## Manual check (human, after the merge, not part of "done")

iPhone, installed app: start a playlist, lock the screen, let 3 tracks play. The lock screen shows previous/next. Take a call
or unplug headphones: the app shows "paused", play on the lock screen continues.

## Check commands

```sh
scripts/check.sh
```

## Do not

- No Web Audio API (SPEC §5).
- No "unlock" trick with silent audio files.
- No handling of network errors here (task 064).

## Report

- `frontend/src/lib/platform.ts`: new `isIos` helper for iPhone/iPad/iPod user agents and MacIntel with touch points.
- `frontend/src/lib/platform.test.ts`: new tests for iOS/iPadOS detection and non-iOS platforms.
- `frontend/src/player/engine.ts`: single-element mode on iOS, ignored `AbortError`/`NotSupportedError` rejections,
  external pause/playing listeners, and same-URL restart on `ended` replacing the repeat-one special case.
- `frontend/src/player/engine.test.ts`: added single-element, rejection, external pause/playing and same-track-end tests;
  `FakeAudio` tracks `paused`/`ended`.
- `frontend/src/player/mediaSession.ts`: `useMediaSession(ios)` skips `seekbackward`/`seekforward` on iOS.
- `frontend/src/player/mediaSession.test.ts`: tests for handler registration with and without iOS.

Checks:
- `scripts/check.sh`: green, backend 522 passed (1 deselected), frontend 291 passed, frontend build succeeded.

Acceptance criteria: all met above.

Deviations: none. Note that `useMediaSession` effect now depends on `ios`.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 522 passed (1 deselected), frontend 291 passed, frontend build succeeded
Findings: none. All acceptance criteria verified against the diff and tests: `isIos` detection (iPhone/iPad/iPod, MacIntel
with touch points, false for Mac without touch points/Android/Windows), single-element engine (one factory call, no preload
at 80 %, synchronous src+play on `ended`), preload/swap tests unchanged, rejected `play()` filtering
(`AbortError`/`NotSupportedError` ignored, `NotAllowedError` stops), external `pause`/`playing` listeners guarded by
current element and `paused`/`ended`, same-URL restart for `[A, A]` and repeat-all single track, `useMediaSession` handler
set with and without iOS, no files outside the named list changed, no new dependencies, no UI texts.
