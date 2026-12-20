# 031 Frontend: track context menu, like, edit, delete, add to playlist

Status: open
Depends on: 022, 023, 027, 030
Milestone: M2

## Goal

Every track row has the context menu of SPEC §6.2 (button and right-click) and a like button: play next, add to queue,
add to playlist (incl. new playlist), like/unlike, edit metadata, go to artist/album, open on YouTube, delete.

## Background

- SPEC §6.2 "Track context menu", §2 (rights), appendix B tracks/likes/playlists endpoints.
- Menu items: "Play next" (`playNext([track])`), "Add to queue" (`addToQueue([track])`) — both disabled for non-ready
  tracks; "Add to playlist" opens a dialog listing library playlists with `can_add` (key `["playlists", "library"]`) plus
  "New playlist" (name input → `POST /api/playlists` then add); "Like"/"Remove from liked songs"; "Edit details";
  "Go to artist"; "Go to album" (only with album); "Open on YouTube"
  (`https://www.youtube.com/watch?v={youtube_id}`, new tab, `rel="noopener noreferrer"`); separator; "Delete" (danger,
  only when `can_delete`) with `ConfirmDialog`.
- Extra items can be passed in by the caller (task 033 adds "Remove from this playlist").
- Like button (heart, lucide `Heart`, filled when liked) in the row before the duration; optimistic update of the
  `liked` flag in cached track lists is not required — invalidate `["tracks"]`, `["track", id]`, `["likes"]`,
  `["playlist"]`, `["album"]`, `["artist"]`, `["search"]`, `["home"]` after success.
- Edit dialog: title, artist, album (empty = none), year (empty = none); sends only changed fields via
  `PATCH /api/tracks/{id}`; shows translated API errors.
- Delete: `DELETE /api/tracks/{id}`; if the track is in the player queue, remove it there is done by task 035 — here only
  invalidate queries. Errors (`track_busy`, `forbidden`) shown translated in the dialog.
- Toast-like feedback ("Added to Mix 1", "Already in Mix 1") as a small transient message at the bottom right
  (`ui/Toast.tsx`, auto-hide after 3 s).

## Files

- `frontend/src/ui/Toast.tsx` (new): `useToast()` with `show(message: string)` and `<ToastViewport />` (mounted in
  `AppLayout`)
- `frontend/src/tracks/mutations.ts` (new): `useLikeTrack()`, `useDeleteTrack()`, `useEditTrack()`,
  `useAddToPlaylist()`, `useCreatePlaylist()` (TanStack mutations with the invalidations above)
- `frontend/src/tracks/TrackMenu.tsx` (new): `TrackMenu({track, extraItems?})` using `ui/Menu`
- `frontend/src/tracks/AddToPlaylistDialog.tsx`, `frontend/src/tracks/EditTrackDialog.tsx` (new)
- `frontend/src/tracks/TrackTable.tsx`: like button column; `onContextMenu` opens the row's menu at the pointer;
  default `renderActions` = `TrackMenu`
- `frontend/src/layout/AppLayout.tsx`: mount `ToastViewport`
- `frontend/src/tracks/TrackMenu.test.tsx` (new)

## Acceptance criteria

- [ ] Menu of a ready track contains the items above; "Delete" only when `can_delete`; "Go to album" only with an album
- [ ] "Play next" puts the track right after the current one in the player store
- [ ] Heart click sends `PUT /api/likes/{id}` for an unliked and `DELETE` for a liked track
- [ ] Edit dialog: changing only the year sends `{"year": 1999}`; clearing the album sends `{"album": null}`
- [ ] Add to playlist "Mix 1" sends `POST /api/playlists/{id}/tracks` with `{"track_ids": [id]}` and shows "Added to
      Mix 1" (or the German text); `skipped: 1` shows "Already in Mix 1"
- [ ] Delete asks for confirmation (dialog, no `window.confirm`) and shows `track_busy` translated on 409
- [ ] Texts in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No `window.confirm`/`prompt`.
- No bulk selection.

## Report

(written by the implementer)

## Review

(written by the reviewer)
