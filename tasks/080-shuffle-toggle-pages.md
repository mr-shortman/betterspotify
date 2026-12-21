# 080 Shuffle as a toggle on playlist/album/artist pages

Status: open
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

- [ ] With a queue playing from the same playlist, pressing Shuffle toggles `shuffle` on/off without changing `index`
      or the current track.
- [ ] With a different (or no) context, pressing Shuffle starts a random track with shuffle on (existing behaviour).
- [ ] The button has `aria-pressed` and the accent class reflecting the toggle state.
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change `toggleShuffle()` semantics in the store.
- Do not change the player-bar shuffle button.

## Report

(written by the implementer)

## Review

(written by the reviewer)
