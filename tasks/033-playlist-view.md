# 033 Frontend: playlist page, editing, sharing, reorder; import target playlist

Status: open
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

- [ ] Owner sees Edit and Delete, no Follow; a non-owner of a shared playlist sees Follow and no Edit/Delete; clicking
      Follow sends `PUT /api/playlists/{id}/follow`
- [ ] Edit dialog sends `PATCH` with changed fields only; choosing "Collaborative" sends `visibility: "collaborative"`
- [ ] "Remove from this playlist" appears only for entries with `can_remove` and sends `DELETE` with that track id
- [ ] A reorder (call the drop handler in the test with from/to indices) sends `PATCH …/tracks/order` with the new order
      of all ids; a 400 `order_mismatch` shows the translated text and triggers a refetch
- [ ] Play starts the playlist with context `{type: "playlist", id}`
- [ ] Import: selecting a playlist for a video card sends `playlist_id`
- [ ] Texts in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No shuffle button yet (task 035).
- No other drag & drop library than dnd-kit.

## Report

(written by the implementer)

## Review

(written by the reviewer)
