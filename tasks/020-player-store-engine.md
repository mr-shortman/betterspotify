# 020 Frontend: player state and audio engine

Status: done
Depends on: 019
Milestone: M1

## Goal

A Zustand store holds the queue and playback state, and an audio engine drives HTML `<audio>` elements from it, including
preloading the next track at 80 %. Pure queue logic is unit-tested.

## Background

- SPEC §5: context playback (only ready tracks), previous restarts after 3 s, end of queue per repeat mode, preload at
  ~80 %. Shuffle, repeat UI and queue editing come in task 035, persistence and normalization in task 036; design the store
  so they can be added.
- `playContext(tracks, startIndex, context)`: keep only `status === "ready"` tracks; the start index is the position of
  the clicked track in the filtered list; replaces queue and context, sets `originalQueue = null`, `positionMs = 0`,
  `isPlaying = true`.
- `playNext(tracks)`: insert the ready ones right after the current index. `addToQueue(tracks)`: append the ready ones.
  If the queue was empty, both start playback at the first inserted track.
- `next()`: `nextIndex(queue.length, index, repeat)`; null → stop (`isPlaying = false`, stay on the last track at
  position 0). `previous()`: `positionMs > 3000` → seek to 0; else index − 1 (at 0: seek to 0). `ended()`: repeat
  `one` → seek 0 and keep playing; otherwise `next()`.
- `nextIndex(length, index, repeat)`: `index + 1 < length` → `index + 1`; else `repeat === "all"` → 0; else null.
- Engine: two `HTMLAudioElement`s, `current` and `preload` (`preload = "auto"`). When the current track changes: if the
  `preload` element already holds that track's URL, swap the elements; else set `current.src`. Play/pause follows
  `isPlaying` (`play()` promise rejections — autoplay blocked — set `isPlaying = false`). `timeupdate` →
  `setPosition(Math.round(currentTime * 1000))`, `loadedmetadata`/`durationchange` → `setDuration`. When
  `currentTime / duration >= 0.8` and a next track exists, set `preload.src` to its stream URL once. `ended` →
  `ended()`. `error` on the current element → `next()`. `seek(ms)` in the store sets `seekRequest`; the engine applies it
  to `currentTime`. Volume: `current.volume = volume` (normalization in task 036).
- Stream URL: `/api/tracks/{id}/stream`.
- The engine gets an audio factory so tests can use fake elements.

## Files

- `frontend/src/player/queue.ts` (new): pure helpers `readyOnly(tracks)`, `nextIndex(length, index, repeat)`,
  `insertAfter<T>(list, index, items)`, `streamUrl(trackId)`
- `frontend/src/player/store.ts` (new): `usePlayer` (Zustand) with state `queue: Track[]`, `originalQueue: Track[] | null`,
  `index: number` (−1 = nothing), `context: PlayerContext`, `isPlaying`, `positionMs`, `durationMs`, `volume` (0..1,
  default 1), `shuffle` (false), `repeat` (`"off"`), `seekRequest: number | null`; actions `playContext`, `playNext`,
  `addToQueue`, `play`, `pause`, `toggle`, `next`, `previous`, `ended`, `seek`, `setVolume`, `setPosition`,
  `setDuration`, `consumeSeek`; selector `currentTrack(state): Track | null`
- `frontend/src/player/engine.ts` (new): `class AudioEngine { constructor(createAudio = () => new Audio()); start(): void;
  stop(): void }` subscribing to `usePlayer`; `useAudioEngine()` hook that starts one engine for the app lifetime
- `frontend/src/player/store.test.ts`, `frontend/src/player/engine.test.ts` (new): engine tests with a fake audio element
  class (records `src`, `play()` calls, `currentTime`, `volume`; tests dispatch `timeupdate`/`ended` themselves)

## Acceptance criteria

- [x] `playContext([pending A, ready B, ready C], 2, ctx)` → queue `[B, C]`, index 1, playing
- [x] `nextIndex(3, 2, "off")` → null, `(3, 2, "all")` → 0, `(3, 0, "off")` → 1
- [x] `previous()` at 5000 ms seeks to 0 and keeps the index; at 1000 ms goes to index − 1
- [x] `playNext([X])` with queue `[A, B]` at index 0 → `[A, X, B]`; `addToQueue([Y])` → `[A, X, B, Y]`; on an empty queue
      `addToQueue([Y])` starts playing Y
- [x] `ended()` with repeat `one` → same index, position 0; at the last track with repeat `off` → `isPlaying` false
- [x] Engine: when the current track changes, `current.src` ends with `/api/tracks/{id}/stream`; at 80 % `preload.src` is
      the next track's URL (set once); after `next()` the elements are swapped and no new `src` is assigned to `current`
- [x] Engine: `ended` event moves to the next track; a rejected `play()` sets `isPlaying` false
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No Web Audio API (SPEC §5: breaks background playback on iOS).
- No UI in this task (task 021).

## Report

- Changed files:
  - `frontend/src/player/queue.ts`: ready filtering, next index, insert-after and stream URL helpers.
  - `frontend/src/player/store.ts`: Zustand player store with queue, playback, seek, volume and repeat actions.
  - `frontend/src/player/engine.ts`: dual-audio engine with track swaps, preload at 80 %, seeks, volume and Media events.
  - `frontend/src/player/store.test.ts`, `frontend/src/player/engine.test.ts`: pure queue/store tests and fake-audio engine tests.
- Checks: `scripts/check.sh`: green (backend 253 passed, frontend 65 passed, build green).
- Acceptance criteria:
  - [x] `playContext([pending A, ready B, ready C], 2, ctx)` → queue `[B, C]`, index 1, playing
  - [x] `nextIndex(3, 2, "off")` → null, `(3, 2, "all")` → 0, `(3, 0, "off")` → 1
  - [x] `previous()` at 5000 ms seeks to 0 and keeps the index; at 1000 ms goes to index − 1
  - [x] `playNext([X])` with queue `[A, B]` at index 0 → `[A, X, B]`; `addToQueue([Y])` → `[A, X, B, Y]`; on an empty queue `addToQueue([Y])` starts playing Y
  - [x] `ended()` with repeat `one` → same index, position 0; at the last track with repeat `off` → `isPlaying` false
  - [x] Engine: when the current track changes, `current.src` ends with `/api/tracks/{id}/stream`; at 80 % `preload.src` is the next track's URL (set once); after `next()` the elements are swapped and no new `src` is assigned to `current`
  - [x] Engine: `ended` event moves to the next track; a rejected `play()` sets `isPlaying` false
  - [x] `scripts/check.sh` green
- Deviations: none.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 253 passed, frontend 65 passed, build green

No findings. All acceptance criteria are met and covered by tests.
