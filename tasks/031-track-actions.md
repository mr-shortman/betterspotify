# 031 Frontend: track context menu, like, edit, delete, add to playlist

Status: done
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

- [x] Menu of a ready track contains the items above; "Delete" only when `can_delete`; "Go to album" only with an album
- [x] "Play next" puts the track right after the current one in the player store
- [x] Heart click sends `PUT /api/likes/{id}` for an unliked and `DELETE` for a liked track
- [x] Edit dialog: changing only the year sends `{"year": 1999}`; clearing the album sends `{"album": null}`
- [x] Add to playlist "Mix 1" sends `POST /api/playlists/{id}/tracks` with `{"track_ids": [id]}` and shows "Added to
      Mix 1" (or the German text); `skipped: 1` shows "Already in Mix 1"
- [x] Delete asks for confirmation (dialog, no `window.confirm`) and shows `track_busy` translated on 409
- [x] Texts in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No `window.confirm`/`prompt`.
- No bulk selection.

## Report

### Changed files

- `frontend/src/ui/Toast.tsx` (new): zustand store `useToast()` (`show(message)`, `dismiss`, auto-hide after 3 s) and
  `<ToastViewport />` fixed at the bottom right, `role="status"`.
- `frontend/src/tracks/mutations.ts` (new): `useLikeTrack` (PUT/DELETE `/api/likes/{id}`), `useDeleteTrack`
  (DELETE `/api/tracks/{id}`), `useEditTrack` (PATCH with only changed fields), `useAddToPlaylist`
  (POST `/api/playlists/{id}/tracks`), `useCreatePlaylist` (POST `/api/playlists`); invalidations
  `["tracks"]`, `["track", id]`, `["likes"]`, `["playlist"]`, `["album"]`, `["artist"]`, `["search"]`, `["home"]`
  for track changes, `["playlists"]` + `["playlist", id]` for playlist changes.
- `frontend/src/tracks/TrackMenu.tsx` (new): `TrackMenu({track, extraItems?, contextPoint?, onContextClose?})` using
  `ui/Menu`: play next, add to queue (both disabled for non-ready), add to playlist, like/unlike, edit details,
  go to artist, go to album (only with album), open on YouTube (`window.open(..., "noopener,noreferrer")`), extra
  items, separator, delete (danger, only `can_delete`) with `ConfirmDialog`; `contextPoint` renders the right-click
  menu in a fixed portal.
- `frontend/src/tracks/AddToPlaylistDialog.tsx` (new): lists `["playlists", "library"]` (disabled when `!can_add`),
  adds the track, "New playlist" name input creates then adds; toasts "Added to {name}" / "Already in {name}";
  translated API errors.
- `frontend/src/tracks/EditTrackDialog.tsx` (new): title, artist, album (empty = none), year (empty = none);
  sends only changed fields via PATCH; translated API errors; save disabled for empty title/artist or invalid year.
- `frontend/src/tracks/TrackTable.tsx`: like button column (lucide `Heart`, filled when liked) before the duration;
  `onContextMenu` prevents default and opens the row's `TrackMenu` at the pointer; default `renderActions` is
  `TrackMenu`; the actions column is now always rendered.
- `frontend/src/layout/AppLayout.tsx`: mounted `<ToastViewport />`.
- `frontend/src/tracks/TrackMenu.test.tsx` (new): 22 tests covering every acceptance criterion.

### Check commands

- `scripts/check.sh`: green — backend: ruff format check, ruff check, mypy, pytest all pass; frontend: typecheck,
  99 tests (17 files) pass, build succeeds.

### Acceptance criteria

- Menu items / Delete only with `can_delete` / Go to album only with album: met — tests "shows all actions of a ready
  track", "hides Delete without can_delete and Go to album without an album", "disables Play next and Add to queue
  for non-ready tracks", "offers unlike instead of like for a liked track".
- Play next after the current track: met — test "play next puts the track right after the current one" (queue `[1, 2]`,
  index unchanged); "add to queue appends at the end of the queue" covers addToQueue.
- Heart PUT/DELETE: met — tests "sends PUT /api/likes/{id} for an unliked track", "sends DELETE /api/likes/{id} for a
  liked track".
- Edit dialog changed-fields-only: met — tests "sends only the changed year" (`{"year": 1999}`) and "sends album null
  when the album is cleared" (`{"album": null}`).
- Add to playlist: met — test "adds the track and shows a toast" (`{"track_ids": [1]}`, toast "Added to Mix 1"),
  "shows the already-in message when the track is skipped" (`skipped: 1` → "Already in Mix 1"), "creates a new playlist
  and adds the track to it"; German texts "Zu {name} hinzugefügt" / "{name} enthält den Titel schon".
- Delete confirmation: met — test "asks for confirmation, never window.confirm, and deletes on 204" (spy on
  `window.confirm` never called) and "shows the translated track_busy error on 409" (error stays visible in the dialog).
- Both languages: met — all texts via `defineMessages` with en+de; test "translates the menu to German".
- `scripts/check.sh` green: met (see above).

### Deviations and open questions

1. Context menu: `ui/Menu` only opens from a visible trigger click, so the right-click menu renders a second `Menu`
   inside a `fixed` portal at the pointer, with a hidden 0×0 button that clicks itself once on mount
   (`AutoOpenTrigger` in `TrackMenu.tsx`). The dropdown is right-aligned (`right-0`), so it grows leftwards from the
   pointer and can hang off-screen for right-clicks near the left edge. `ui/Menu` was not changed (not in the file
   list); an `align`/controlled-`open` prop on `Menu` would be the clean fix if exact pointer anchoring is wanted.
2. Delete confirmation: `ConfirmDialog` closes itself right after confirming and offers no error slot, so the
   confirmation stays open while the mutation is running or failed (a `deleting` ref guards `onClose`) to show the
   translated `track_busy`/`forbidden` inside the dialog. `ui/Dialog` was not changed.
3. `TrackRowProps.renderActions` became required because `TrackTable` always renders the actions column (default
   `TrackMenu`); callers passing a custom `renderActions` keep working unchanged.
4. The like column header uses `sr-only` text ("Like"/"Gefällt mir") for accessibility; the button itself carries the
   same aria-label as the menu item.
5. "Open on YouTube" uses `window.open(url, "_blank", "noopener,noreferrer")` because menu items are buttons, not
   anchors; the window features are the equivalent of `rel="noopener noreferrer"`.
6. No optimistic `liked` update (explicitly not required); caches are invalidated after success instead.

### Rework 1

Changed `frontend/src/tracks/TrackTable.tsx` (`extraItems` prop and `TrackActionsContext` passed as third argument to
`renderActions`), `frontend/src/tracks/TrackMenu.tsx` (clamp the context menu portal inside the viewport using measured or
estimated menu size), `frontend/src/tracks/EditTrackDialog.tsx` and `frontend/src/tracks/AddToPlaylistDialog.tsx` (reset
mutations when opening), and `frontend/src/tracks/TrackMenu.test.tsx` (extra items in context menu, custom
`renderActions` context, bottom-left viewport clamp, stale edit/add errors). `scripts/check.sh` green.

### Rework 2

Changed `frontend/src/tracks/TrackMenu.tsx` (notify `TrackMenu` when `AutoOpenTrigger` opens the menu so the layout effect
measures the actual `[role="menu"]`, cap menus wider than the viewport to `innerWidth - 16`, only include the separator
with Delete), `frontend/src/tracks/AddToPlaylistDialog.tsx` (guard `createAndAdd` against pending mutations and re-entry)
and `frontend/src/tracks/TrackMenu.test.tsx` (wide/tall clamp test, viewport-width cap test, no-separator assertion,
extra-items test with deletable track, double-Enter pending test). `scripts/check.sh` green.

## Review

### Round 1 (DeepSeek, 2026-12-20)

Checks: `scripts/check.sh` green; backend 327 passed (1 deselected), frontend 99 passed (17 files), build ok.

- [x] `frontend/src/tracks/TrackTable.tsx:228` `renderRowActions` / `onContextMenu` (line 129): when a caller passes
  `renderActions` (e.g. task 033's `<TrackMenu track={t} extraItems={[...]} />`), right-click still calls
  `event.preventDefault()` and sets `contextPoint`, but the custom actions never receive `contextPoint`/`onContextClose`,
  so no context menu appears (and the browser menu is suppressed). Expected: right-click works on every row and can carry
  caller extra items. Add an optional `extraItems?: (track: Track) => MenuItem[]` prop to `TrackTable` and pass it to the
  default `TrackMenu` (or pass `contextPoint`/`onContextClose` as extra args to `renderActions`), and add a test that
  right-clicks a `TrackTable` with extra items and finds the extra `menuitem`. — Added `extraItems` and a
  `TrackActionsContext` third argument to `renderActions`; both right-click extra items and custom actions are tested.
- [x] `frontend/src/tracks/TrackMenu.tsx:214-220` context menu portal: the portal is placed at the raw pointer
  `style={{ left: x, top: y }}` while the dropdown is right-aligned (`right-0`, `min-w-44` = 176px) and grows downward.
  A right-click near the bottom of the viewport (or with x < 176) puts most of the menu, including "Delete", outside the
  viewport and unreachable. Expected: the whole menu stays inside the viewport (clamp left to at least the menu width and
  top to at most `window.innerHeight - menuHeight`, flipping/clamping as needed). Add a test with a pointer near the
  bottom/left edge (e.g. `clientY = window.innerHeight - 10`, `clientX = 10`) asserting the portal position keeps the menu
  in bounds. — The portal now clamps left/top against the measured (or estimated) menu size and viewport bounds, with a
  bottom-left edge test.
- [x] `frontend/src/tracks/EditTrackDialog.tsx:50-56` and `frontend/src/tracks/AddToPlaylistDialog.tsx:49-51`: the
  mutation objects (`edit`, `add`, `create`) are not reset when the dialog opens/closes, so an error from a previous
  attempt stays visible when the dialog is reopened later (e.g. PATCH fails, close, open Edit details again -> old error
  shown before saving; same for a failed add). Expected: opening the dialog shows no stale error (`edit.reset()` /
  `add.reset(); create.reset()` in the `open` effect), with a test that fails a PATCH, closes and reopens and expects the
  error text to be gone. — Both dialogs reset their mutations in the `open` effect, and reopen tests cover stale errors.

### Round 2 (DeepSeek, 2026-12-20)

Checks: `scripts/check.sh` green; backend 339 passed (1 deselected), frontend 104 passed (17 files), build ok.
Round 1 fixes verified: `extraItems`/`TrackActionsContext` work for right-click, dialogs reset stale errors. The context
menu clamp is still incomplete (finding below).

- [x] `frontend/src/tracks/TrackMenu.tsx:181-198` `useLayoutEffect` / `measuredSize`: the measurement effect only runs
  when `TrackMenu` re-renders with changed `[contextPoint, measuredSize]`. The dropdown is opened by state inside `Menu`
  (`AutoOpenTrigger` clicks the hidden trigger in a passive effect), which re-renders `Menu` but not `TrackMenu`, so the
  layout effect never sees `[role="menu"]` and `measuredSize` stays `null`. Clamping therefore always uses the guessed
  width `176`, which is too narrow for longer labels (`"Zur Warteschlange hinzufügen"` ~250px, `"Remove from this
  playlist"` ~230px): right-click at `clientX = 10` clamps `left` to `184` and the wider dropdown extends past the left
  viewport edge, so the round-1 clamp finding is not fully fixed. Expected: the real rendered menu width/height is
  measured after it opens and used for clamping (e.g. have `AutoOpenTrigger` bump a state in `TrackMenu` after clicking
  so the layout effect runs with the dropdown already in the DOM, or observe the portal subtree with a MutationObserver),
  and the menu is capped to the viewport width if it is wider than `innerWidth - 16`. Add a test that mocks the menu's
  `getBoundingClientRect` to a wide/tall rect (e.g. 260×400), right-clicks at `(10, innerHeight - 10)`, and asserts
  `left >= 260 + 8` and `top <= innerHeight - 400 - 8`. — `AutoOpenTrigger` now calls `onOpened` to bump an `openTick`
  state so `TrackMenu` re-renders with the dropdown in the DOM, the layout effect measures the real rect and caps wide
  menus with `max-width: innerWidth - 16`; wide/tall clamp and viewport-cap tests added.
- [x] `frontend/src/tracks/TrackMenu.tsx:165` `items`: `{ separator: true }` is always included even when
  `track.can_delete` is false, so every non-deletable track's menu ends with a dangling divider. Expected: the separator
  is only rendered when the Delete item (or another item after it) is present; add an assertion in "hides Delete without
  can_delete" that `queryByRole("separator")` is `null`. — The separator is now part of the `track.can_delete` branch,
  the hides-Delete test asserts no separator and the extra-items test uses a deletable track.
- [x] `frontend/src/tracks/AddToPlaylistDialog.tsx:74-79,116-120` `createAndAdd` / Enter handler: pressing Enter in the
  "New playlist" input calls `createAndAdd()` without checking `create.isPending` / `add.isPending` (the Create button is
  disabled while pending, but the key handler is not). Pressing Enter twice quickly creates two playlists. Expected:
  `createAndAdd` returns early when `create.isPending || add.isPending`; add a test with a pending `POST /api/playlists`
  response where two Enter presses send exactly one `POST /api/playlists`. — `createAndAdd` now returns early for
  pending mutations and an in-flight ref guard, reset on open/create error/add settle; a double-Enter pending test was
  added.

### Round 3 (DeepSeek, 2026-12-20)

Checks: `scripts/check.sh` green; backend 339 passed (1 deselected), frontend 107 passed (17 files), build ok.
Round 2 fixes verified: the context menu measures the real rendered menu after `AutoOpenTrigger` opens it (bump of
`openTick` triggers the layout effect), caps wide menus to `innerWidth - 16` and clamps left/top against the measured
size; the separator is only added with the Delete item; `createAndAdd` returns early for pending mutations and an
in-flight ref, with a double-Enter test. No findings remain.
