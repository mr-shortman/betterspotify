# 080 Shuffle as a toggle on playlist/album/artist pages

Status: done
Depends on: –
Milestone: M6

## Goal

The Shuffle button on the playlist, album and artist pages behaves like the player-bar toggle: if the current queue
belongs to that page, it toggles shuffle on/off without restarting the current track; otherwise it shuffle-plays (the
current behaviour). The button reflects the on/off state.

## Background

`toggleShuffle()` already keeps the current track and shuffles only the rest of the queue (SPEC §5). The page buttons
(`PlaylistPage`, `AlbumPage`, `ArtistPage`) always call `shufflePlay()` (`playContext` with a random track + `toggleShuffle`),
which restarts playback every time instead of acting as a toggle.

Decision: each page's Shuffle button checks `usePlayer` state. If `context` matches this page (`type` + `id`) and a
track is playing (queue non-empty), it calls `toggleShuffle()`; otherwise it does the existing `shufflePlay()`. The
button shows `aria-pressed={shuffle && contextMatches}` and the accent class when on. Add a small helper
`matchesContext(context, type, id)` (e.g. `frontend/src/player/context.ts`) used by all three pages.

## Files

- `frontend/src/player/context.ts` (new): `matchesContext(context: PlayerContext, type: PlayerContext["type"], id: number | null): boolean`.
- `frontend/src/playlists/PlaylistPage.tsx`, `frontend/src/albums/AlbumPage.tsx`,
  `frontend/src/artists/ArtistPage.tsx`: toggle-aware Shuffle button.
- Extend the existing page tests (`frontend/src/playlists/PlaylistPage.test.tsx`, artist/album tests as present).

## Acceptance criteria

- [x] With a queue playing from the same playlist, pressing Shuffle toggles `shuffle` on/off without changing `index`
      or the current track.
- [x] With a different (or no) context, pressing Shuffle starts a random track with shuffle on (existing behaviour).
- [x] The button has `aria-pressed` and the accent class reflecting the toggle state.
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change `toggleShuffle()` semantics in the store.
- Do not change the player-bar shuffle button.

## Report

(written by the implementer)

### Changed files

- `frontend/src/player/context.ts`: new helper `matchesContext(context, type, id)` comparing context type and id.
- `frontend/src/playlists/PlaylistPage.tsx`: Shuffle button toggles when the queue matches this playlist and has tracks, otherwise shuffle-plays; reflects state via `aria-pressed` and `text-accent`.
- `frontend/src/albums/AlbumPage.tsx`: same toggle-aware Shuffle button for the album context.
- `frontend/src/artists/ArtistPage.tsx`: same toggle-aware Shuffle button for the artist context.
- `frontend/src/playlists/PlaylistPage.test.tsx`: tests for toggling on the matching context (index/current track kept, aria-pressed and accent class) and shuffle-play on a different context.
- `frontend/src/artists/artists.test.tsx`: the same two tests for `ArtistPage` and `AlbumPage`.

### Check commands

- `scripts/check.sh`: green — backend 555 passed / 1 deselected, mypy and ruff clean, frontend typecheck, 436 tests passed, build ok. (First run had three unrelated flaky timing failures in auth/spotifyReview tests under load; targeted rerun and second full run were green.)

### Acceptance criteria

- With a queue playing from the same playlist, pressing Shuffle toggles `shuffle` on/off without changing `index` or the current track: met — covered for playlist, album and artist pages by the new tests.
- With a different (or no) context, pressing Shuffle starts a random track with shuffle on: met — new tests with a deterministic `Math.random` spy assert the new context, index and `shuffle === true`; the no-queue path runs the unchanged shufflePlay logic.
- The button has `aria-pressed` and the accent class reflecting the toggle state: met — `aria-pressed={shuffle && contextMatches}` and `className` with `text-accent` when active; asserted in tests.
- `scripts/check.sh` green: met (see above).

### Deviations and open questions

- None. Toggle is also gated on a non-empty queue, per the task background ("queue non-empty").

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed / 1 deselected, mypy and ruff clean, frontend 436 passed, build ok
No findings.
