# 035 Frontend: queue panel, shuffle, repeat

Status: open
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

- [ ] `shuffleRest([a,b,c,d,e], 1, seededRandom)` keeps `a,b` in place and returns a permutation of `c,d,e`
- [ ] Shuffle on then off restores `[a,b,c,d,e]` with the same current track; a track added via `addToQueue` while
      shuffled appears at the end after shuffle off
- [ ] `cycleRepeat` goes off → all → one → off; the repeat button shows `Repeat1` for one
- [ ] `moveInQueue` moves an upcoming track; moving the current track or to its position is ignored
- [ ] Removing the current track via `removeTrackEverywhere` continues with the next track
- [ ] Queue panel lists upcoming tracks in order and the remove button removes one
- [ ] Texts in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No server persistence yet (task 036).

## Report

(written by the implementer)

## Review

(written by the reviewer)
