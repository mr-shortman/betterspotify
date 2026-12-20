# 034 Frontend: artist and album pages, rename and merge artists

Status: open
Depends on: 033
Milestone: M2

## Goal

`/artists/:id` and `/albums/:id` show tracks, total duration and a play button; artists can be renamed and merged, with
the merge offered automatically when a rename collides with an existing artist.

## Background

- SPEC §4 (rename/merge), §6.2 "Artist / album", appendix B artists/albums endpoints.
- Artist page: header with the artist name (lucide `User` placeholder image, no artist photos), `track_count`, total
  duration, Play (context `{type: "artist", id}`), menu with "Rename" and "Merge into…". Sections: Albums (grid of
  album cards like the library albums tab), Tracks (`TrackTable`).
- Rename dialog: name input → `PATCH /api/artists/{id}`; on 409 `artist_exists` the dialog switches to "An artist named
  X already exists. Merge this artist into X?" with a Merge button → `POST /api/artists/{id}/merge {into_id: other_id}` →
  navigate to `/artists/{other_id}` (replace).
- Merge dialog: text filter over `["artists"]` (excluding the current artist), pick one, confirm text "All tracks and
  albums of A move to B. A is removed." → merge → navigate to the target.
- After rename/merge invalidate `["artists"]`, `["artist"]`, `["albums"]`, `["album"]`, `["tracks"]`, `["search"]`.
- Album page: `Cover` 200 px from `cover_youtube_id`, "Album" label, title, artist link, year, track count, duration,
  Play (context `{type: "album", id}`), `TrackTable` without the album column.
- Unknown id (404) → a "not found" message with a link back to the library.

## Files

- `frontend/src/artists/ArtistPage.tsx`, `frontend/src/artists/RenameArtistDialog.tsx`,
  `frontend/src/artists/MergeArtistDialog.tsx`, `frontend/src/albums/AlbumPage.tsx` (new)
- `frontend/src/library/AlbumsTab.tsx`: extract the album card into `frontend/src/albums/AlbumCard.tsx` and reuse it
- `frontend/src/routes.tsx`: `/artists/:id`, `/albums/:id`
- `frontend/src/artists/artists.test.tsx` (new)

## Acceptance criteria

- [ ] Artist page lists albums and tracks; Play starts with context `{type: "artist", id}`
- [ ] Rename to a free name sends `PATCH` and updates the header
- [ ] Rename answered with 409 `artist_exists` (`other_id: 9`) shows the merge question; confirming posts
      `{into_id: 9}` and navigates to `/artists/9`
- [ ] Merge dialog does not list the current artist; filtering by "bea" narrows the list
- [ ] Album page shows year and artist link, Play uses context `{type: "album", id}`
- [ ] 404 shows the not-found message
- [ ] Texts in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No album editing UI (album changes go through track edit).

## Report

(written by the implementer)

## Review

(written by the reviewer)
