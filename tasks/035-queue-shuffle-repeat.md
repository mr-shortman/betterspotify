# 035 Frontend: queue panel, shuffle, repeat

Status: done
Depends on: 034
Milestone: M2

## Goal

The player supports shuffle and the three repeat modes, and a queue panel shows the current and upcoming tracks, which
can be reordered by drag & drop and removed. Playlist, album and artist pages get a Shuffle button.

## Background

- SPEC §5 (shuffle semantics, repeat, queue).
- `toggleShuffle()`: on → `originalQueue = queue`; keep the tracks up to and including the current one, shuffle the rest
  (Fisher–Yates with an injectable `random: () => number`, default `Math.random`). Off → restore the original order:
  `queue = originalQueue` with tracks that were added to the queue while shuffling appended in their current order, index
  = position of the current track there; `originalQueue = null`. `playNext`/`addToQueue` while shuffling also insert into
  `originalQueue` (after the current track / at the end).
- `cycleRepeat()`: off → all → one → off.
- `moveInQueue(from, to)` (indices in `queue`; the current track can not be moved, upcoming tracks only),
  `removeFromQueue(index)` (not the current one). `removeTrackEverywhere(trackId)`: removes all entries of a deleted track
  (keeps playing if it is not current; if current → `next()` first).
- Queue panel (desktop: right drawer 360 px over the content, toggled by a lucide `ListMusic` button in the player bar;
  closes on Escape): "Now playing" (current track), "Next up" (upcoming tracks, sortable with dnd-kit, each with a remove
  button), empty state. With repeat `all`, "Next up" shows only the tracks after the current one (no wrap-around list).
- Player bar: shuffle button (lucide `Shuffle`, accent color when on) and repeat button (`Repeat`, `Repeat1` for one,
  accent when not off).
- Shuffle buttons on playlist/album/artist pages: `playContext(...)` with the first track chosen randomly, then
  `toggleShuffle()` so shuffle is on.
- When the `track` server event reports `deleted`, call `removeTrackEverywhere` (hook it into `applyServerEvent`'s caller
  in `useServerEvents`).

## Files

- `frontend/src/player/queue.ts`: `shuffleRest<T>(list: T[], index: number, random?: () => number): T[]`,
  `moveItem<T>(list: T[], from: number, to: number): T[]`
- `frontend/src/player/store.ts`: `toggleShuffle`, `cycleRepeat`, `moveInQueue`, `removeFromQueue`,
  `removeTrackEverywhere`, `originalQueue` handling in `playNext`/`addToQueue`
- `frontend/src/player/QueuePanel.tsx` (new), `frontend/src/player/PlayerBar.tsx` (shuffle, repeat, queue buttons)
- `frontend/src/playlists/PlaylistPage.tsx`, `frontend/src/artists/ArtistPage.tsx`, `frontend/src/albums/AlbumPage.tsx`:
  Shuffle button
- `frontend/src/events/useServerEvents.ts`: deleted tracks → `removeTrackEverywhere`
- `frontend/src/player/shuffle.test.ts`, `frontend/src/player/QueuePanel.test.tsx` (new)

## Acceptance criteria

- [x] `shuffleRest([a,b,c,d,e], 1, seededRandom)` keeps `a,b` in place and returns a permutation of `c,d,e`
- [x] Shuffle on then off restores `[a,b,c,d,e]` with the same current track; a track added via `addToQueue` while
      shuffled appears at the end after shuffle off
- [x] `cycleRepeat` goes off → all → one → off; the repeat button shows `Repeat1` for one
- [x] `moveInQueue` moves an upcoming track; moving the current track or to its position is ignored
- [x] Removing the current track via `removeTrackEverywhere` continues with the next track
- [x] Queue panel lists upcoming tracks in order and the remove button removes one
- [x] Texts in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No server persistence yet (task 036).

## Report

(written by the implementer)

**Changed files**

- `frontend/src/player/queue.ts`: added `shuffleRest` (Fisher–Yates over everything after the current index, injectable
  `random`, default `Math.random`) and `moveItem`.
- `frontend/src/player/store.ts`: added `toggleShuffle`, `cycleRepeat`, `moveInQueue`, `removeFromQueue`,
  `removeTrackEverywhere`; `playNext`/`addToQueue` insert into `originalQueue` while shuffled; `playContext` and the
  empty-queue start reset shuffle so the `originalQueue` invariant holds.
- `frontend/src/player/QueuePanel.tsx` (new): right drawer (360 px, closes on Escape) with "Now playing" and "Next up";
  upcoming tracks sortable with dnd-kit (reorders via `moveInQueue`) and removable.
- `frontend/src/player/PlayerBar.tsx`: shuffle button (accent when on), repeat button (`Repeat`/`Repeat1`, accent when
  not off, per-mode label), queue button toggling the panel.
- `frontend/src/playlists/PlaylistPage.tsx`, `frontend/src/artists/ArtistPage.tsx`, `frontend/src/albums/AlbumPage.tsx`:
  Shuffle button — `playContext` with a randomly chosen ready track, then `toggleShuffle()`.
- `frontend/src/events/useServerEvents.ts`: a `track` event with status `deleted` calls
  `removeTrackEverywhere(id)`.
- `frontend/src/player/shuffle.test.ts` (new), `frontend/src/player/QueuePanel.test.tsx` (new): tests from the
  acceptance criteria.

**Check commands**

- `scripts/check.sh`: green — backend 339 passed (1 network deselected), ruff/mypy clean, frontend typecheck clean,
  173 frontend tests passed (23 files), build ok.

**Acceptance criteria**

- shuffleRest keeps the head and permutes the rest: met — `shuffle.test.ts` "keeps the head in place and permutes the
  rest" (seeded LCG, head `[a,b]`, tail a permutation of `c,d,e`, input list untouched).
- Shuffle off restores the original order with the same current track; tracks added while shuffled end up last: met —
  `toggleShuffle` restores `originalQueue` and looks up the current track's index there; `addToQueue` appends to both
  queues while shuffled; tested in `shuffle.test.ts`.
- `cycleRepeat` off → all → one → off, `Repeat1` icon for one: met — tested in `QueuePanel.test.tsx` (label and
  `.lucide-repeat-1` icon class).
- `moveInQueue` moves upcoming tracks only, current track and its position ignored: met — tested in `shuffle.test.ts`.
- `removeTrackEverywhere` on the current track continues with the next: met — tested in `shuffle.test.ts` and via the
  server event in `applyServerEvent.test.ts`.
- Queue panel lists upcoming tracks in order, remove button removes one: met — `QueuePanel.test.tsx`.
- Texts in both languages: met — all new strings via `defineMessages` (en + de).
- `scripts/check.sh` green: met.

**Deviations and open questions**

- `applyServerEvent.test.ts` is not listed under "Files", but the deleted-track hook lives in `useServerEvents`, whose
  test infrastructure (FakeEventSource, setupHook) is in that file; the hook test was added there instead of
  duplicating the stubs in a new file.
- `moveInQueue` and `removeFromQueue` only change `queue`, not `originalQueue` (task names queue indices only); a
  reorder while shuffled is therefore lost when shuffle is turned off again. Removing a track via
  `removeTrackEverywhere` filters both queues. (Rework 1: `removeFromQueue` now also drops the removed track from
  `originalQueue`, so removals survive turning shuffle off; reorders still do not.)
- `removeTrackEverywhere` on the current track when there is no next track (repeat off): playback stops, the last
  remaining track stays as current (paused), mirroring `next()`; if the queue becomes empty, index is -1.
- `playContext` resets shuffle to off (a new context starts fresh); the page Shuffle buttons then call `toggleShuffle()`
  as specified.
- The queue button is always enabled (panel shows its empty state); shuffle/repeat buttons are disabled without a
  track, like the other transport controls.

**Rework 1**

- Changed files: `frontend/src/player/store.ts` — `removeFromQueue` now also drops one occurrence of the removed
  track's id from `originalQueue` (finding 1); `removeTrackEverywhere` derives the new index by scanning forward from
  `index + 1` for the first track that is not the deleted id, skipping all copies, wrapping only for `repeat: "all"`,
  and mapping the found position into the filtered queue; when no track remains it stops (`isPlaying: false`, index -1
  or the last remaining track) (finding 2). `frontend/src/player/shuffle.test.ts`: four regression tests (removal
  survives shuffle off; duplicate-only queue empties and stops; duplicate copies after the current track fall back to
  the last remaining track; `repeat: "all"` wraps to a remaining track).
- Check commands: `scripts/check.sh` green — backend 339 passed (1 deselected), ruff/mypy clean, frontend typecheck
  clean, 177 frontend tests passed (23 files), build ok.
- Note on finding 2: review case (2) expected `isPlaying` unchanged, but with repeat off no track follows the deleted
  current track, so per the finding's own fix rule ("stop with `isPlaying: false` when no remaining track follows")
  playback stops — matching `next()` and the existing last-track test; the keep-playing variant applies only with
  `repeat: "all"` (wrapped scan), which the new test covers.

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 339 passed (1 deselected), frontend 173 passed (23 files), build ok
- [x] `frontend/src/player/store.ts:139` `removeFromQueue`: with shuffle on, the removed track stays in `originalQueue`, so turning shuffle off brings it back. Test case: `playContext([a, b, c], 0, ctx)`, `toggleShuffle()`, `removeFromQueue(1)`, `toggleShuffle()` → expect `queue` to contain neither the removed track (only `a` and one of the remaining tracks), currently all three are back. Fix: when `state.originalQueue` is set, also drop the removed track from it (by id, one occurrence) so the removal survives turning shuffle off. — Fixed: `removeFromQueue` drops one occurrence of the removed id from `originalQueue`; regression test "keeps the removal when shuffle is turned off again".
- [x] `frontend/src/player/store.ts:145` `removeTrackEverywhere`: when the current track is deleted and a duplicate of it is the next entry, the computed index can point past the end of the filtered queue while `isPlaying` stays true. Test cases: (1) `playContext([track(1), track(1)], 0, ctx)` then `removeTrackEverywhere(1)` → expect empty queue, `index === -1`, `isPlaying === false`; currently `queue` is `[]`, `index === 0`, `isPlaying === true`. (2) `playContext([track(2), track(1), track(1)], 1, ctx)` then `removeTrackEverywhere(1)` → expect `index === 0`, current `track(2)`, `isPlaying` unchanged; currently `index === 1` (out of range). Fix: derive the new index from the filtered queue, skipping all copies of the deleted id (scan forward from `state.index + 1`, wrapping only for `repeat === "all"`; stop with `isPlaying: false` when no remaining track follows). — Fixed: scan forward skipping all copies of the deleted id (wrap only for `repeat: "all"`), map the found position into the filtered queue, stop when nothing remains; see the Rework 1 note on case (2)'s `isPlaying`.

### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 339 passed (1 deselected), frontend 177 passed (23 files), build ok
- Both round-1 findings verified fixed: `removeFromQueue` drops one occurrence of the removed id from `originalQueue` (regression test passes); `removeTrackEverywhere` now scans forward skipping all copies of the deleted id, wraps only for `repeat: "all"`, maps the surviving position into the filtered queue and stops with `index === -1` on an empty queue. Case (2) stops with `isPlaying: false` on the last remaining track, consistent with `next()` and the existing last-track test.
- No new findings.
