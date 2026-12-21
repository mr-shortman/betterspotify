# 067 Track list on phones: tap to play, fewer columns, working drag handles

Status: done
Depends on: 066
Milestone: M5

## Goal

On a phone one tap on a track plays it, the list fits the screen width, and tracks can be reordered with a finger.

## Background

- SPEC §6.1 "Touch devices". Today a row starts only by double click or by a play button that appears on hover. Tailwind 4 applies
  `hover:`/`group-hover:` only on devices that can hover, so on a phone that button never appears.
- `lib/platform.ts`: new `isTouchDevice(): boolean` → `typeof window.matchMedia === "function" &&
  window.matchMedia("(hover: none)").matches` (jsdom has no `matchMedia`; tests stub it).
- `TrackRow`: new `onClick`: if `isTouchDevice()`, the track is ready and the target is not interactive
  (`isInteractiveTarget`) → `onPlay(track, index)`. Double click with a mouse stays; when `isTouchDevice()`, `onDoubleClick`
  does nothing (else a double tap plays twice).
- Columns: number, album and added (header and cells) get `hidden md:table-cell`. The title cell gets
  `w-full max-w-0 md:w-auto md:max-w-none`, so long titles are cut off with "…" instead of widening the table.
- Drag handles in `QueuePanel` and `SortableTrackTable` get the class `touch-none`; without it the browser scrolls instead of
  dragging. The rest of the row still scrolls.
- `LibraryPage` tabs: the `<nav>` gets `overflow-x-auto`, the links `whitespace-nowrap`, so the five tabs do not break on 375 px.
- Page padding `p-6` → `p-4 md:p-6` in `LibraryPage` and `PlaylistPage` (all three containers).

## Files

- `frontend/src/lib/platform.ts`, `frontend/src/tracks/TrackTable.tsx`, `frontend/src/player/QueuePanel.tsx`,
  `frontend/src/playlists/SortableTrackTable.tsx`, `frontend/src/library/LibraryPage.tsx`,
  `frontend/src/playlists/PlaylistPage.tsx`
- `frontend/src/tracks/TrackTable.test.tsx`: new cases

## Acceptance criteria

- [x] `matchMedia("(hover: none)")` matches: one click on a ready row calls `onPlay` once with its index; a click on the artist
      link, the like button or the "…" menu does not; a click on a `pending` row does not; a double click makes no extra call
      through `onDoubleClick`
- [x] No `matchMedia`, or no match: a single click does not play, a double click plays once (existing tests unchanged)
- [x] Number, album and added cells and headers have `hidden md:table-cell`
- [x] The drag handles in the queue and in the sortable playlist table have `touch-none`
- [x] `scripts/check.sh` green

## Manual check (human, after the merge, not part of "done")

iPhone and Android: tap plays, long titles are cut off, no sideways scrolling, reordering by the handle works.

## Check commands

```sh
scripts/check.sh
```

## Do not

- No separate mobile list component; it stays the same table.
- No swipe gestures on rows.

## Report

- `frontend/src/lib/platform.ts`: added `isTouchDevice(): boolean` using `matchMedia("(hover: none)")`.
- `frontend/src/tracks/TrackTable.tsx`: tap-to-play on touch devices via row `onClick` with interactive-target and readiness checks, disabled row `onDoubleClick` on touch, hid number/album/added columns below `md`, truncated title cells with `w-full max-w-0 md:w-auto md:max-w-none`.
- `frontend/src/tracks/TrackTable.test.tsx`: added cases for touch tap/double-click behavior, mouse behavior and responsive columns/title truncation.
- `frontend/src/player/QueuePanel.tsx`: added `touch-none` to the queue row drag handle.
- `frontend/src/playlists/SortableTrackTable.tsx`: added `touch-none` to the playlist row drag handle.
- `frontend/src/library/LibraryPage.tsx`: horizontally scrollable, non-wrapping tab links and `p-4 md:p-6` padding.
- `frontend/src/playlists/PlaylistPage.tsx`: `p-4 md:p-6` padding on all three page containers.

Checks:
- `scripts/check.sh`: green, backend 555 passed, frontend 318 passed, frontend build passed.
- One earlier combined run hit two unrelated 5s timeouts in `share.test.ts` and `settings.test.tsx`; a rerun of those files and a full rerun of `scripts/check.sh` were green.

Acceptance criteria:
- Touch matchMedia: met (single click plays ready row once; artist link, like button and menu do not; pending row does not; `onDoubleClick` makes no extra call).
- No matchMedia / no match: met (single click does not play, double click plays once; existing tests unchanged).
- Number, album and added headers/cells: met (`hidden md:table-cell`).
- Drag handles: met (`touch-none` in queue and sortable playlist table).
- `scripts/check.sh` green: met.

Deviations and open questions:
- The title header cell also carries `w-full max-w-0 md:w-auto md:max-w-none` so header and body columns stay aligned.
- No tests were added outside `frontend/src/tracks/TrackTable.test.tsx` as the task file only names that test file.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 331 passed, typecheck and build green

No findings. All acceptance criteria met and covered by tests in `frontend/src/tracks/TrackTable.test.tsx`; tap-to-play, interactive-target filtering, double-click on touch, responsive columns, title truncation, `touch-none` handles and the responsive page/tab layout match the task and SPEC §6.1.
