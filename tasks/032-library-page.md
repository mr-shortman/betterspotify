# 032 Frontend: library with tabs, sidebar playlists

Status: open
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

- [ ] `/library` shows the Playlists tab; `/library/liked` the liked songs; tab links switch routes
- [ ] "Shared by others" lists discover playlists and is hidden when the list is empty
- [ ] `matchesFilter("beyo", "Beyoncé")` → true; `matchesFilter("", "x")` → true; `matchesFilter("zz", "a", null)` → false
- [ ] Artists tab sorted by track count shows the artist with more tracks first
- [ ] `PlaylistCover` with 4 ids renders 4 images; with `has_custom_cover` renders one image with the cover URL
- [ ] Sidebar lists library playlists and links to them
- [ ] New playlist dialog posts the name and navigates to the new playlist
- [ ] Texts in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No playlist page yet (task 033), no artist/album pages yet (task 034).

## Report

(written by the implementer)

## Review

(written by the reviewer)
