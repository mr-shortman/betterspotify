# 077 End-of-queue: next always advances, natural end stops cleanly

Status: open
Depends on: –
Milestone: M6

## Goal

The Next button always does something useful at the end of the queue: it wraps to the first playable track and keeps
playing. A natural end (track finishes, repeat off, no next track) stops cleanly with the track still selected and the
bar at its end, instead of silently resetting the position to 0.

## Background

Today `frontend/src/player/store.ts` `next()` calls `nextPlayable` (in `frontend/src/offline/playable.ts`) and, when it
returns `null`, sets `{ isPlaying: false, positionMs: 0, durationMs: 0 }` — so Next on the last track stops the music
mid-track and resets the bar, which reads as "the button does nothing". `ended()` at end-of-queue also resets
`positionMs` to 0.

Decision:

- `next()`: when `nextPlayable` returns `null`, fall back to the first playable track and keep playing; only stop when
  there is no playable track at all.
- `ended()`: when `nextPlayable` returns `null`, stop but leave `positionMs`/`durationMs` unchanged (the track is shown
  as finished), and clear `waitingForNetwork`.

Add a `firstPlayable(state)` helper next to `nextPlayable` in `offline/playable.ts`: the first index `i` in
`0..len-1` whose track `isPlayable`, or `null`.

## Files

- `frontend/src/offline/playable.ts`: `firstPlayable(state: {queue: Track[]; index: number; repeat: RepeatMode}): number | null`.
- `frontend/src/player/store.ts`: `next()` and `ended()` as above.
- `frontend/src/player/store.test.ts` and/or `frontend/src/offline/offline.test.ts`: new tests.

## Acceptance criteria

- [ ] `next()` on the last track (queue `[a, b, c]`, index 2, repeat off) sets index 0, `isPlaying` stays true,
      `positionMs` 0.
- [ ] `next()` with a single-track queue restarts index 0 and keeps `isPlaying` true.
- [ ] `ended()` at the last track (repeat off) sets `isPlaying === false` and leaves `positionMs`/`durationMs`
      unchanged; with a following track it still advances (existing behaviour).
- [ ] Offline: `next()` wraps only to a downloaded (playable) track; `firstPlayable` returns `null` when nothing is
      playable.
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change repeat semantics; `repeat: "all"` still wraps on natural end (unchanged).
- Do not change the queue panel UI.

## Report

(written by the implementer)

## Review

(written by the reviewer)
