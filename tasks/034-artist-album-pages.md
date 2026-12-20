# 034 Frontend: artist and album pages, rename and merge artists

Status: done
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

- [x] Artist page lists albums and tracks; Play starts with context `{type: "artist", id}`
- [x] Rename to a free name sends `PATCH` and updates the header
- [x] Rename answered with 409 `artist_exists` (`other_id: 9`) shows the merge question; confirming posts
      `{into_id: 9}` and navigates to `/artists/9`
- [x] Merge dialog does not list the current artist; filtering by "bea" narrows the list
- [x] Album page shows year and artist link, Play uses context `{type: "album", id}`
- [x] 404 shows the not-found message
- [x] Texts in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No album editing UI (album changes go through track edit).

## Report

(written by the implementer)

**Changed files**

- `frontend/src/artists/ArtistPage.tsx` (new): header with `User` placeholder, artist label, track count, total
  duration, Play (`{type: "artist", id}`) and an options menu with Rename and Merge into…; album grid (AlbumCard)
  and `TrackTable`; 404 shows the translated error with a link back to the library; invalidates `artists`,
  `artist`, `albums`, `album`, `tracks`, `search` after rename/merge.
- `frontend/src/artists/RenameArtistDialog.tsx` (new): name input → `PATCH /api/artists/{id}`; on 409
  `artist_exists` it reads `other_id` from the error, fetches the other artist's name and switches to the merge
  question; Merge posts `{into_id}` and navigates to `/artists/{other_id}` with replace.
- `frontend/src/artists/MergeArtistDialog.tsx` (new): text filter over `["artists"]` excluding the current artist,
  pick one, confirm text "All tracks and albums of A move to B. A is removed.", merge, navigate to the target.
- `frontend/src/albums/AlbumPage.tsx` (new): 200 px `Cover`, "Album" label, title, artist link, year, track count,
  duration, Play (`{type: "album", id}`), `TrackTable` without the album column; 404 not-found with library link.
- `frontend/src/albums/AlbumCard.tsx` (new): album card extracted from the library albums tab, reused in both places.
- `frontend/src/library/AlbumsTab.tsx`: uses the extracted `AlbumCard` instead of the inline card markup.
- `frontend/src/routes.tsx`: added `/artists/:id` and `/albums/:id`.
- `frontend/src/artists/artists.test.tsx` (new): 9 tests from the acceptance criteria (English and German).
- `frontend/src/lib/api.ts`: `ApiError` now keeps the extra fields of the error object in `details` (needed for
  `other_id` on 409 `artist_exists`); deviation from the file list, no behaviour change for existing callers.

**Check commands**

- `scripts/check.sh`: green (backend format/lint/mypy/pytest passed, frontend typecheck, 151 tests passed, build ok).

**Acceptance criteria**: all met, see the checkboxes above; the tests cover each one.

**Deviations / open questions**

- `frontend/src/lib/api.ts` is not in the file list but was needed: the 409 `artist_exists` carries `other_id` in the
  error object (SPEC appendix B), and `ApiError` dropped extra fields. Added `details` to `ApiError`; existing
  callers (`useMe`, `errors.ts`) are unaffected.
- The merge question needs the other artist's name, which the 409 body does not carry (only `other_id`), so the
  dialog fetches `GET /api/artists/{other_id}` once after the conflict.
- Artist-page track list keeps the album column (the task only removes it on the album page).

**Rework 1**

- `frontend/src/artists/RenameArtistDialog.tsx`: `merge.onSuccess` calls `onClose()` before navigating to the target artist; the open effect now also resets the `rename` and `merge` mutations, so reopening after a cancelled 409 conflict shows a clean form.
- `frontend/src/artists/MergeArtistDialog.tsx`: `merge.onSuccess` calls `onClose()` before navigating.
- `frontend/src/albums/AlbumPage.tsx`: cover renders at exactly 200 px (`h-[200px] w-[200px]`) instead of 192 px (`h-48 w-48`).
- `frontend/src/artists/artists.test.tsx`: the 409-merge and merge-dialog tests assert no dialog remains after navigation; a new test cancels after the 409, reopens Rename and asserts no alert and the original name.
- `scripts/check.sh`: green (backend ruff/mypy clean, 339 passed; frontend typecheck, 152 tests passed, build ok).

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-12-20)
Checks: `scripts/check.sh` green — backend 339 passed (1 deselected), ruff/mypy clean; frontend 151 passed (21 files), typecheck and build ok.

- [x] `frontend/src/artists/RenameArtistDialog.tsx:72-75` `merge.onSuccess`: after a successful merge it only calls `onChanged()` and `navigate("/artists/{otherId}", { replace: true })`, never `onClose()`. The `/artists/:id` route keeps the same `ArtistPage` instance mounted when the param changes, so `renameOpen` stays `true` and the dialog remains open on the target artist page (the open effect then resets it to the rename form if the target name differs). Expected: after confirming the merge question the dialog closes and the target artist page is shown without any dialog. Fix: call `onClose()` in `merge.onSuccess` (before/next to `navigate`), and add a test asserting `screen.queryByRole("dialog")` is null after the target artist heading appears. — Fixed: `merge.onSuccess` now calls `onClose()` before navigating; the 409 test asserts no dialog remains after the target heading appears.
- [x] `frontend/src/artists/MergeArtistDialog.tsx:69-72` `merge.onSuccess`: same issue — navigates to the target artist without calling `onClose()`, so the merge dialog stays open over the target artist page (with `mergeOpen` still true in the mounted `ArtistPage`). Expected: the dialog closes after the merge and navigation. Fix: call `onClose()` in `onSuccess`; extend the merge test to assert `screen.queryByRole("dialog")` is null after the target artist heading appears. — Fixed: `onSuccess` now calls `onClose()`; the merge test asserts no dialog remains after the target heading appears.
- [x] `frontend/src/artists/RenameArtistDialog.tsx:46-50` open `useEffect`: it resets `name` and `conflict` but not the mutation state. After a rename fails with 409 `artist_exists`, closing the dialog (Cancel) and reopening Rename shows the stale red alert "An artist with this name already exists." before the user has done anything, because `rename.error` is still set (`rename.isPending`/error persist while the always-mounted component is closed). Expected: reopening the dialog shows a clean form without an error. Fix: call `rename.reset(); merge.reset();` in the open effect; add a test that triggers the 409, cancels, reopens Rename and asserts no `role="alert"` is present. — Fixed: the open effect now calls `rename.reset()` and `merge.reset()`; a new test triggers the 409, cancels, reopens and asserts no alert and the original name.
- [x] `frontend/src/albums/AlbumPage.tsx:82` header `Cover`: `className="h-48 w-48 shrink-0"` renders 12rem = 192 px, but the task requires a 200 px cover ("Album page: `Cover` 200 px from `cover_youtube_id`"), as on the playlist page (`PlaylistCover size={200}`). Expected: the album cover is 200×200 px. Fix: use `h-[200px] w-[200px]` (or `style={{ width: 200, height: 200 }}`) so the rendered size is exactly 200 px. — Fixed: the cover uses `h-[200px] w-[200px]`, so it renders exactly 200 px.

### Round 2 (DeepSeek, 2026-12-20)
Checks: `scripts/check.sh` green — backend 339 passed (1 deselected), ruff/mypy clean; frontend 152 passed (21 files), typecheck and build ok.

All round-1 findings verified fixed:
- `RenameArtistDialog.tsx` `merge.onSuccess` calls `onClose()` before navigating; the 409 test asserts no dialog remains on the target page.
- `MergeArtistDialog.tsx` `onSuccess` calls `onClose()` before navigating; the merge test asserts no dialog remains.
- `RenameArtistDialog.tsx` open effect resets `name`, `conflict`, `rename` and `merge`; the new cancel/reopen test asserts no alert and the original name.
- `AlbumPage.tsx` cover uses `h-[200px] w-[200px]` (200 px).

No new findings. All acceptance criteria met.
