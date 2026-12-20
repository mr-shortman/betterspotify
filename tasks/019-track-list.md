# 019 Frontend: track table and "All tracks"

Status: done
Depends on: 018, 014
Milestone: M1

## Goal

A reusable track table shows tracks with cover, title, artist, album, date added and duration; non-ready tracks are
greyed out with their status. The library route shows all tracks with infinite scrolling, sorting and filters.

## Background

- SPEC §3.4 (only `ready` is playable), §6.2 "Library" (All tracks: server-side sort, "Added by me", status filter),
  appendix B `GET /api/tracks`.
- Until task 032 builds the tabbed library, `/library/:tab?` renders the all-tracks view for every tab.
- Table columns (desktop): `#` (index, turns into a play button on row hover for ready tracks), cover 40 px, title + artist
  (artist is a link to `/artists/{id}`), album (link to `/albums/{id}` or empty), added (relative time), duration. Row
  height 56 px. Non-ready rows: `opacity-50`, a status badge instead of the duration (translated status; failed rows show
  the translated `error_code` as `title` tooltip), not playable.
- Playing: double-click on a ready row, Enter on a focused row, or the hover play button → `onPlay(track, index)`. The
  player is wired in task 021; until then `AllTracksPage` passes a no-op.
- Covers: `<img src="/api/covers/{youtube_id}?size=120" loading="lazy">`; `has_cover === false` or load error → a
  neutral square with the lucide `Music` icon.
- All tracks: `useInfiniteQuery` with key `["tracks", {sort, order, added_by, status}]`, `limit=50`, loads the next page
  when a sentinel element becomes visible (`IntersectionObserver`). Controls: sort select (Date added, Title, Artist,
  Album, Duration), order toggle, toggle "Added by me", select "All / Ready only". Empty state with a link to `/import`.

## Files

- `frontend/src/tracks/Cover.tsx` (new): `Cover({youtubeId, hasCover, size: 120 | 600, className?})`
- `frontend/src/tracks/TrackTable.tsx` (new): `TrackTable({tracks, onPlay, currentTrackId?, renderActions?, showAlbum = true,
  showAdded = true, startIndex = 0})`; `renderActions?: (track: Track, index: number) => ReactNode` renders the last
  column (used for menus later); the row of `currentTrackId` is highlighted in the accent color
- `frontend/src/library/AllTracksPage.tsx` (new)
- `frontend/src/routes.tsx`: `/library/:tab?` → `AllTracksPage`
- `frontend/src/tracks/TrackTable.test.tsx`, `frontend/src/library/AllTracksPage.test.tsx` (new)

## Acceptance criteria

- [x] A `pending` track row is greyed, shows the translated status and does not call `onPlay` on double-click; a ready
      row calls `onPlay(track, index)`
- [x] `Cover` with `hasCover: false` renders the placeholder icon and no `<img>`
- [x] The artist name links to `/artists/{artist.id}`
- [x] `AllTracksPage` requests `/api/tracks?sort=added_at&order=desc&limit=50` first; toggling "Added by me" requests with
      `added_by=me`; changing sort to Title requests `sort=title&order=asc`
- [x] With `next_cursor` set, the next request carries `cursor=<value>` when the sentinel intersects (mock
      `IntersectionObserver` in the test)
- [x] Texts in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No virtualized list library (not a dependency); pages of 50 are fine.
- No context menu yet (task 031).

## Report

- Changed files:
  - `frontend/src/tracks/Cover.tsx`: lazy cover image with placeholder fallback.
  - `frontend/src/tracks/TrackTable.tsx`: reusable track table with hover play, keyboard/double-click play, links, statuses and actions column.
  - `frontend/src/library/AllTracksPage.tsx`: infinite track list with sort, order, added-by-me and status filters.
  - `frontend/src/routes.tsx`: `/library/:tab?` renders `AllTracksPage`.
  - `frontend/src/tracks/TrackTable.test.tsx`, `frontend/src/library/AllTracksPage.test.tsx`: tests.
- Checks: `scripts/check.sh`: green (backend 253 passed, frontend 49 passed, build green).
- Acceptance criteria:
  - [x] A `pending` track row is greyed, shows the translated status and does not call `onPlay` on double-click; a ready row calls `onPlay(track, index)`
  - [x] `Cover` with `hasCover: false` renders the placeholder icon and no `<img>`
  - [x] The artist name links to `/artists/{artist.id}`
  - [x] `AllTracksPage` requests `/api/tracks?sort=added_at&order=desc&limit=50` first; toggling "Added by me" requests with `added_by=me`; changing sort to Title requests `sort=title&order=asc`
  - [x] With `next_cursor` set, the next request carries `cursor=<value>` when the sentinel intersects (mock `IntersectionObserver` in the test)
  - [x] Texts in both languages
  - [x] `scripts/check.sh` green
- Deviations: none.
- Rework 1: prevented row handlers from reacting to events from links/buttons, deduplicated double-click on the play button, and hid the empty state on request errors; added tests.
- Rework 2: removed the play button `onDoubleClick` handler and time-based guard; double-click is deduplicated solely by `event.detail > 1`.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 253 passed, frontend 49 passed, build green

- [x] `frontend/src/tracks/TrackTable.tsx:78-88` (`onDoubleClick`/`onKeyDown` on `<tr>`): events from interactive children bubble to the row. Double-clicking the hover play button calls `onPlay` three times (two `click` + bubbled `dblclick`), and pressing Enter on the focused artist/album link triggers the row handler and plays the track instead of navigating. Expected: row play handlers only act when the event target is the row itself (or ignore events originating in `a`/`button`). Add tests: double-click on the play button calls `onPlay` once; Enter on the artist link does not call `onPlay`. (Fixed: row handlers ignore interactive targets; play button deduplicates click/double-click; tests added.)
- [x] `frontend/src/library/AllTracksPage.tsx:146-152` (error vs empty state): when the `/api/tracks` request fails, `query.isPending` is false and `tracks` is empty, so the error message and the "No tracks yet." empty state with the import link render together. Expected: handle error and empty separately; render the empty state only when `!query.isPending && !query.isError && tracks.length === 0`. Add a test with a 500 response asserting the error is shown and `No tracks yet.` is absent. (Fixed: empty state requires `!query.isError`; test added.)

### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 253 passed, frontend 52 passed, build green

- [x] `frontend/src/tracks/TrackTable.tsx:72-79,108` (`playFromButton` + `onDoubleClick` on the play button): the play button still handles `dblclick`, and the duplicate guard relies on a hardcoded 300 ms `Date.now()` window. A real browser double-click may take up to ~500 ms, so the second click is ignored via `event.detail > 1` but the `dblclick` then passes the 300 ms check and calls `onPlay` a second time. Expected: double-clicking the play button calls `onPlay` exactly once regardless of click timing. Remove `onDoubleClick` from the button (the row handler already ignores interactive targets) and rely only on `onClick` with `event.detail > 1`; drop the `Date.now()` guard. Update the test to use `fireEvent.click(button, { detail: 1 })`, `fireEvent.click(button, { detail: 2 })`, `fireEvent.doubleClick(button)` and assert one call (optionally with a mocked `Date.now` gap > 300 ms). (Fixed: removed button `onDoubleClick` and time guard; only `onClick` with `event.detail > 1`; test updated.)

### Round 3 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 253 passed, frontend 52 passed, build green

No findings. Previous rounds' fixes verified in the diff and by tests.
