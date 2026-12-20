# 032 Frontend: library with tabs, sidebar playlists

Status: done
Depends on: 031, 024, 025
Milestone: M2

## Goal

`/library/:tab` shows the five tabs of SPEC §6.2 (Playlists, Liked songs, Artists, Albums, All tracks) with sorting and
filtering, including the "Shared by others" section; the sidebar lists the user's library playlists.

## Background

- SPEC §6.2 "Library", "Discovering shared playlists"; appendix B lists.
- Tabs as links: `playlists` (default for `/library`), `liked`, `artists`, `albums`, `tracks` (the existing
  `AllTracksPage` content becomes the `tracks` tab).
- Playlists tab: grid of `PlaylistCard`s for `["playlists", "library"]` with a "New playlist" button (dialog: name →
  `POST /api/playlists` → navigate to `/playlists/{id}`); below a heading "Shared by others" with `["playlists",
  "discover"]` (hidden when empty). Text filter over names.
- Liked tab: `TrackTable` of `GET /api/likes` (`["likes"]`), play with context `{type: "liked", id: null}`, text filter
  over title/artist/album, sort select (Date liked, Title, Artist).
- Artists tab: list (`["artists"]`) with name and track count, links to `/artists/{id}`, text filter, sort name/track
  count. Albums tab: grid with `Cover` (600 px, from `cover_youtube_id`), title, artist, year; filter; sort
  title/year/artist.
- `PlaylistCover({playlist, size})`: custom cover (`/api/playlists/{id}/cover?v={updated_at}`) if `has_custom_cover`;
  else 2×2 collage of `cover_youtube_ids` (120 px covers; with 1–3 ids use the first one full size); none → placeholder
  (lucide `ListMusic`).
- Sidebar: under the nav a scrollable "Playlists" section with library playlists (name, small cover), link to
  `/playlists/{id}`, active state.
- Filters are client side on the loaded list (lists are small); the text filter is case- and accent-insensitive
  (`normalize("NFKD")`, strip combining marks, lowercase).

## Files

- `frontend/src/library/LibraryPage.tsx` (new), `frontend/src/library/PlaylistsTab.tsx`, `LikedTab.tsx`,
  `ArtistsTab.tsx`, `AlbumsTab.tsx` (new); `AllTracksPage.tsx` becomes the `tracks` tab content (rename to
  `TracksTab.tsx`)
- `frontend/src/playlists/PlaylistCover.tsx`, `frontend/src/playlists/PlaylistCard.tsx`,
  `frontend/src/playlists/NewPlaylistDialog.tsx` (new)
- `frontend/src/lib/text.ts` (new): `foldText(s: string): string` (the normalization above), `matchesFilter(filter: string,
  ...fields: (string | null | undefined)[]): boolean`
- `frontend/src/layout/Sidebar.tsx`: playlists section
- `frontend/src/routes.tsx`: `/library/:tab?` → `LibraryPage`
- `frontend/src/library/library.test.tsx`, `frontend/src/lib/text.test.ts` (new)

## Acceptance criteria

- [x] `/library` shows the Playlists tab; `/library/liked` the liked songs; tab links switch routes
- [x] "Shared by others" lists discover playlists and is hidden when the list is empty
- [x] `matchesFilter("beyo", "Beyoncé")` → true; `matchesFilter("", "x")` → true; `matchesFilter("zz", "a", null)` → false
- [x] Artists tab sorted by track count shows the artist with more tracks first
- [x] `PlaylistCover` with 4 ids renders 4 images; with `has_custom_cover` renders one image with the cover URL
- [x] Sidebar lists library playlists and links to them
- [x] New playlist dialog posts the name and navigates to the new playlist
- [x] Texts in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No playlist page yet (task 033), no artist/album pages yet (task 034).

## Report

(written by the implementer)

### Changed files

- `frontend/src/lib/text.ts` (new): `foldText` (NFKD, strip combining marks, lowercase) and `matchesFilter` for
  case-/accent-insensitive client-side filters.
- `frontend/src/lib/text.test.ts` (new): unit tests for both functions, including the acceptance cases.
- `frontend/src/playlists/PlaylistCover.tsx` (new): custom cover (`/api/playlists/{id}/cover?v={updated_at}`), else
  2×2 collage of 120 px covers for 4 ids, first cover full size (600 px) for 1–3 ids, `ListMusic` placeholder.
- `frontend/src/playlists/PlaylistCard.tsx` (new): grid card with cover, name and track count, links to
  `/playlists/{id}`.
- `frontend/src/playlists/NewPlaylistDialog.tsx` (new): name input → `POST /api/playlists` (reuses
  `useCreatePlaylist` from `tracks/mutations.ts`) → navigate to `/playlists/{id}`.
- `frontend/src/library/LibraryPage.tsx` (new): five tabs as links (`playlists` default for `/library`, `liked`,
  `artists`, `albums`, `tracks`); unknown tabs fall back to Playlists.
- `frontend/src/library/PlaylistsTab.tsx` (new): `["playlists", "library"]` grid with a "New playlist" button,
  text filter over names, and the "Shared by others" section (`["playlists", "discover"]`, hidden when empty).
- `frontend/src/library/LikedTab.tsx` (new): `TrackTable` of `["likes"]`, play with context `{type: "liked", id: null}`,
  text filter over title/artist/album, client-side sort (Date liked = server order, Title, Artist).
- `frontend/src/library/ArtistsTab.tsx` (new): `["artists"]` list with name and track count, links to
  `/artists/{id}`, text filter, client-side sort name / track count (more tracks first).
- `frontend/src/library/AlbumsTab.tsx` (new): `["albums"]` grid with 600 px `Cover`, title, artist, year; text
  filter over title/artist; client-side sort title / year (newest first) / artist.
- `frontend/src/library/TracksTab.tsx` (renamed from `AllTracksPage.tsx`): component renamed to `TracksTab`,
  content unchanged; becomes the `tracks` tab.
- `frontend/src/library/TracksTab.test.tsx` (renamed from `AllTracksPage.test.tsx`): imports and describe block
  updated to `TracksTab`; tests unchanged.
- `frontend/src/layout/Sidebar.tsx`: scrollable "Playlists" section under the nav listing `["playlists", "library"]`
  playlists with small `PlaylistCover`, links to `/playlists/{id}`, active state via `NavLink`.
- `frontend/src/routes.tsx`: `/library/:tab?` now renders `LibraryPage`.
- `frontend/src/library/library.test.tsx` (new): tests for the acceptance criteria below.

### Check commands

- `scripts/check.sh`: green — backend 339 passed, frontend 126 passed, typecheck and build ok.

### Acceptance criteria

- Met: `/library` shows Playlists, `/library/liked` the liked songs, clicking tab links switches the tab
  (library.test.tsx).
- Met: "Shared by others" lists discover playlists and the section is hidden when the list is empty (tested).
- Met: `matchesFilter("beyo", "Beyoncé")` → true, `matchesFilter("", "x")` → true, `matchesFilter("zz", "a", null)`
  → false (text.test.ts).
- Met: Artists tab sorted by track count puts the artist with more tracks first (tested, with name sort as tiebreak).
- Met: `PlaylistCover` with 4 ids renders 4 images; with `has_custom_cover` one image with the cover URL
  (also tested: 1–3 ids → first cover full size; none → placeholder).
- Met: Sidebar lists library playlists and links to them (tested).
- Met: New playlist dialog posts the name and navigates to `/playlists/{id}` (POST body and navigation tested).
- Met: all new UI texts exist in English and German via `defineMessages`; German rendering tested.
- Met: `scripts/check.sh` green.

### Deviations and open questions

- The task file list did not name `AllTracksPage.test.tsx`, but renaming the component required renaming its test
  file to `TracksTab.test.tsx` (imports/labels updated, test logic unchanged).
- Liked tab: "Date liked" keeps the server order (like time desc) since `GET /api/likes` has no like timestamp;
  Title/Artist sorts are client-side. The "Added" column is hidden there (`showAdded={false}`) because `added_at`
  is the import date, not the like date.
- Artists/albums sorting is client-side on the loaded list (lists are small), matching the task's filter approach;
  the API `sort` params are not used.
- `PlaylistCover` sizes: collage tiles and the sidebar use small display sizes; the single full cover requests the
  600 px URL. Custom cover URL carries `?v={updated_at}` as specified.
- Sidebar playlist query reuses `["playlists", "library"]`, so creating a playlist (invalidation in
  `useCreatePlaylist`) updates the sidebar too.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 339 passed (1 deselected), frontend 126 passed, typecheck and build ok
- No findings. All acceptance criteria are met and covered by tests; diff stays within the task scope (test rename of
  `AllTracksPage.test.tsx` is required by the component rename and explained in the report); no SPEC A/B/C deviations,
  no new dependencies, no hard-coded UI strings.

