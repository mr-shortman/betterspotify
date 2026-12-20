# 033 Frontend: playlist page, editing, sharing, reorder; import target playlist

Status: rework
Depends on: 032, 028, 029
Milestone: M2

## Goal

`/playlists/:id` shows a playlist with cover, info and its tracks; owners edit name, description, visibility and cover,
reorder by drag & drop and delete; collaborators add/reorder/remove their own entries; others can follow. The import
dialog can import a single video straight into a playlist.

## Background

- SPEC §2 (visibility, follow, collaborative rules), §6.2 "Playlist view", appendix B "Playlists".
- Header: `PlaylistCover` (200 px), "Playlist" label with the visibility (Private / Shared / Collaborative), name,
  description, owner name, `track_count` and total duration; buttons: Play (context `{type: "playlist", id}`, starts at
  the first ready track), Follow/Following (only when not owner), Edit (owner), Delete (owner, `ConfirmDialog`, then
  navigate to `/library`).
- Edit dialog (owner): name, description, visibility as three radio options with one-line explanations ("Only you",
  "Others can listen and follow", "Others can also add tracks"), cover: upload (`<input type="file"
  accept="image/jpeg,image/png,image/webp">` → `PUT /api/playlists/{id}/cover` as `FormData`), remove custom cover.
- Track list: `TrackTable` over `entries.map(e => e.track)`; extra menu item "Remove from this playlist" when
  `entry.can_remove` (`DELETE /api/playlists/{id}/tracks`). When `can_reorder`, rows get a drag handle (lucide
  `GripVertical`) and are sortable with `@dnd-kit/sortable` (`SortableContext` + `verticalListSortingStrategy`,
  keyboard sensor too); on drop: update the cached order immediately, send `PATCH …/tracks/order` with all track ids,
  on error (e.g. `order_mismatch`) show the translated message and refetch.
- Empty playlist: hint "Find tracks in Search or the Library and add them with the … menu."
- Import dialog: for video cards a select "Add to playlist" (none + library playlists with `can_add`); the chosen id is
  sent as `playlist_id`.
- Invalidate `["playlist", id]`, `["playlists"]` after changes.

## Files

- `frontend/src/playlists/PlaylistPage.tsx`, `frontend/src/playlists/EditPlaylistDialog.tsx`,
  `frontend/src/playlists/SortableTrackTable.tsx` (new; wraps `TrackTable` rows with dnd-kit — add an optional
  `rowWrapper`/`dragHandle` prop to `TrackTable` if needed)
- `frontend/src/tracks/TrackTable.tsx`: optional drag handle support (only what `SortableTrackTable` needs)
- `frontend/src/import/PreviewCard.tsx`, `frontend/src/import/ImportPage.tsx`: target playlist select and `playlist_id`
- `frontend/src/routes.tsx`: `/playlists/:id`
- `frontend/src/playlists/PlaylistPage.test.tsx` (new)

## Acceptance criteria

- [x] Owner sees Edit and Delete, no Follow; a non-owner of a shared playlist sees Follow and no Edit/Delete; clicking
      Follow sends `PUT /api/playlists/{id}/follow`
- [x] Edit dialog sends `PATCH` with changed fields only; choosing "Collaborative" sends `visibility: "collaborative"`
- [x] "Remove from this playlist" appears only for entries with `can_remove` and sends `DELETE` with that track id
- [x] A reorder (call the drop handler in the test with from/to indices) sends `PATCH …/tracks/order` with the new order
      of all ids; a 400 `order_mismatch` shows the translated text and triggers a refetch
- [x] Play starts the playlist with context `{type: "playlist", id}`
- [x] Import: selecting a playlist for a video card sends `playlist_id`
- [x] Texts in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No shuffle button yet (task 035).
- No other drag & drop library than dnd-kit.

## Report

(written by the implementer)

### Rework 1 (2026-12-20)

- Changed: `frontend/src/playlists/EditPlaylistDialog.tsx` (seeding effect resets the three mutations and runs only
  once per playlist id via a `seededPlaylistId` ref, so refetches while open no longer discard unsaved edits),
  `frontend/src/playlists/PlaylistPage.tsx` (delete success removes the `["playlist", id]` detail cache),
  `frontend/src/playlists/PlaylistPage.test.tsx` (three regression tests, each verified to fail without the fix).
- `scripts/check.sh`: green — backend ruff/mypy/pytest pass; frontend typecheck, 142 tests (20 files), build pass.

### Changed files

- `frontend/src/tracks/TrackTable.tsx`: optional `rowWrapper`/`dragColumn` props; rows accept drag props (ref, style,
  className, leading handle cell) that a wrapper attaches via `cloneElement`.
- `frontend/src/playlists/SortableTrackTable.tsx` (new): dnd-kit sortable rows (`SortableContext`,
  `verticalListSortingStrategy`, pointer + keyboard sensors, `GripVertical` handle) and the exported
  `usePlaylistReorder` hook: optimistic cache update, `PATCH …/tracks/order` with all ids, refetch afterwards,
  previous order restored on error.
- `frontend/src/playlists/EditPlaylistDialog.tsx` (new): name, description, three visibility radios with one-line
  hints, cover upload (`PUT …/cover` as FormData) and remove custom cover; PATCH sends changed fields only.
- `frontend/src/playlists/PlaylistPage.tsx` (new): `/playlists/:id` page — cover (200 px), visibility label, name,
  description, owner, track count, duration; Play, Follow/Following (non-owner), Edit/Delete (owner, ConfirmDialog,
  navigate to `/library`); sortable or plain track list; "Remove from this playlist" for `can_remove` entries;
  empty-playlist hint; reorder and action errors as translated alerts.
- `frontend/src/routes.tsx`: route `/playlists/:id`.
- `frontend/src/import/PreviewCard.tsx`: "Add to playlist" select for video cards (none + library playlists with
  `can_add`), stored as `playlistId` on the card state.
- `frontend/src/import/ImportPage.tsx`: library playlists query, `playlistId: null` on video cards, sends
  `playlist_id` when set.
- `frontend/src/playlists/PlaylistPage.test.tsx` (new): 13 tests from the acceptance criteria.

### Check commands

- `scripts/check.sh`: green — backend ruff format/check, mypy, pytest all pass; frontend typecheck, 139 tests
  (126 existing + 13 new), build pass.

### Acceptance criteria

- Owner/non-owner buttons and Follow PUT: met — tests "shows Edit and Delete for the owner and no Follow" and
  "shows Follow instead of Edit and Delete for a non-owner and sends PUT on click".
- Edit dialog changed fields only / collaborative: met — "sends a PATCH with only the changed fields" and
  "choosing Collaborative sends visibility collaborative".
- Remove from playlist: met — "offers Remove from this playlist only for removable entries and sends the track id".
- Reorder: met — "sends the complete new order of track ids" (drop handler called with indices 0→2, body
  `{track_ids: [2, 3, 1]}`), "updates the cached order immediately while the request is in flight", and
  "shows the translated order_mismatch message and refetches on 400".
- Play context: met — "starts playback with the playlist context on Play".
- Import playlist_id: met — "sends playlist_id when a playlist is selected for a video card".
- Both languages: met — all new texts via `defineMessages` (en/de); German test covers page and dialog.
- `scripts/check.sh` green: met.

### Deviations and notes

- The reorder drop handler is exposed as the exported `usePlaylistReorder` hook returning `reorder(from, to)`; the
  test calls it directly with indices as the acceptance criterion describes, because dnd-kit drag events cannot be
  simulated reliably in jsdom. `SortableTrackTable`'s `onDragEnd` maps ids to indices and calls the same function.
- The import criterion test lives in `PlaylistPage.test.tsx` (the only new test file the task names); existing
  `import.test.tsx` passes unchanged because the playlist select only renders when the library query succeeds.
- Cover upload happens immediately on file selection; the dialog stays open and the header cover refreshes via the
  invalidated `playlist` query. "Remove cover" shows only when `has_custom_cover`.
- Follow toggles: `PUT …/follow` when not following, `DELETE …/follow` when already following ("Following" button).
- Play button is disabled when no entry is ready; `playContext` still starts at the first ready track otherwise.

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-12-20)
Checks: `scripts/check.sh` green — backend 339 passed (1 deselected), mypy/ruff clean; frontend 139 passed (20 files), typecheck and build ok.

- [x] `frontend/src/playlists/EditPlaylistDialog.tsx:64-69` `useEffect` and mutations (`save`, `updateCover`, `removeCover`): the open effect resets name/description/visibility but never calls `.reset()` on the three mutations, so an error from a previous attempt stays visible after closing and reopening the dialog (same bug class fixed for `EditTrackDialog`/`AddToPlaylistDialog` in task 031). Expected: opening the dialog shows no stale error. Fix: call `save.reset(); updateCover.reset(); removeCover.reset();` in the `open` effect; add a test that fails a PATCH, closes, reopens and expects the error text to be gone. — Fixed: the seeding effect now resets all three mutations; new test "shows no stale error after a failed save and reopening the dialog" (fails without the fix).
- [x] `frontend/src/playlists/EditPlaylistDialog.tsx:64-69` `useEffect` dependency `[open, playlist]`: `playlist` is a fresh object on every query refetch, and cover upload/remove invalidates `["playlist", id]` while the dialog stays open. After a refetch the effect overwrites the form fields, discarding unsaved name/description/visibility edits (e.g. type a new name, upload a cover -> name reverts). Expected: unsaved field edits survive a playlist update/refetch while the dialog is open; the fields reset only when the dialog opens (or when `playlist.id` changes). Fix: depend on `open` and `playlist.id`, and/or seed from the response instead of resetting on every `playlist` reference change; add a test that edits the name, uploads a cover, lets the playlist refetch, and asserts the name input still holds the typed value. — Fixed: the effect now seeds only once per playlist id (`seededPlaylistId` ref), so refetches while open keep unsaved edits; new test "keeps unsaved name edits when the playlist refetches while the dialog stays open" (fails without the fix).
- [x] `frontend/src/playlists/PlaylistPage.tsx:96-102` `deletePlaylist.onSuccess`: only `["playlists"]` is invalidated, not `["playlist", playlistId]` as required by "Invalidate `["playlist", id]`, `["playlists"]` after changes". Because the app uses `staleTime: 30_000`, navigating back to the deleted playlist route within 30 s serves the cached detail and shows the deleted playlist instead of refetching. Expected: the deleted playlist's detail cache is removed/invalidated on delete success (e.g. `queryClient.removeQueries({ queryKey: ["playlist", playlistId] })` or invalidate both keys); add a test asserting the `["playlist", 1]` cache is gone/invalidated after confirming Delete. — Fixed: delete success now `removeQueries(["playlist", playlistId])` besides invalidating `["playlists"]`; new test "removes the playlist detail cache when the playlist is deleted" (fails without the fix).
- [ ] `frontend/src/playlists/EditPlaylistDialog.tsx:64-69` `useEffect` dependency `[open, playlist]`: `playlist` is a fresh object on every query refetch, and cover upload/remove invalidates `["playlist", id]` while the dialog stays open. After a refetch the effect overwrites the form fields, discarding unsaved name/description/visibility edits (e.g. type a new name, upload a cover -> name reverts). Expected: unsaved field edits survive a playlist update/refetch while the dialog is open; the fields reset only when the dialog opens (or when `playlist.id` changes). Fix: depend on `open` and `playlist.id`, and/or seed from the response instead of resetting on every `playlist` reference change; add a test that edits the name, uploads a cover, lets the playlist refetch, and asserts the name input still holds the typed value.
- [ ] `frontend/src/playlists/PlaylistPage.tsx:96-102` `deletePlaylist.onSuccess`: only `["playlists"]` is invalidated, not `["playlist", playlistId]` as required by "Invalidate `["playlist", id]`, `["playlists"]` after changes". Because the app uses `staleTime: 30_000`, navigating back to the deleted playlist route within 30 s serves the cached detail and shows the deleted playlist instead of refetching. Expected: the deleted playlist's detail cache is removed/invalidated on delete success (e.g. `queryClient.removeQueries({ queryKey: ["playlist", playlistId] })` or invalidate both keys); add a test asserting the `["playlist", 1]` cache is gone/invalidated after confirming Delete.
