# 019 Frontend: track table and "All tracks"

Status: open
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

- [ ] A `pending` track row is greyed, shows the translated status and does not call `onPlay` on double-click; a ready
      row calls `onPlay(track, index)`
- [ ] `Cover` with `hasCover: false` renders the placeholder icon and no `<img>`
- [ ] The artist name links to `/artists/{artist.id}`
- [ ] `AllTracksPage` requests `/api/tracks?sort=added_at&order=desc&limit=50` first; toggling "Added by me" requests with
      `added_by=me`; changing sort to Title requests `sort=title&order=asc`
- [ ] With `next_cursor` set, the next request carries `cursor=<value>` when the sentinel intersects (mock
      `IntersectionObserver` in the test)
- [ ] Texts in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No virtualized list library (not a dependency); pages of 50 are fine.
- No context menu yet (task 031).

## Report

(written by the implementer)

## Review

(written by the reviewer)
