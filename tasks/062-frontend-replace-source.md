# 062 Frontend: "Replace source" in the track menu

Status: done
Depends on: 058
Milestone: M4

## Goal

Every track's context menu has "Replace source". It opens a dialog where the user pastes a YouTube video link; the
track then downloads the new video while keeping its title, likes and playlists.

## Background

- SPEC §3.7, §6.2 "Track context menu", appendix B `POST /api/tracks/{id}/source`, appendix C (`same_source`,
  `source_in_use`, `track_busy`, download codes).
- Menu item after "Edit details": label EN "Replace source" / DE "Quelle ersetzen", icon `Replace` from lucide-react
  (already a dependency), available to every user. Disabled while the track is `downloading` or `processing`.
- `ReplaceSourceDialog.tsx` (uses `Dialog` from `src/ui/`):
  - title "Replace source" / "Quelle ersetzen"
  - text EN "Paste a YouTube link to the right video. The audio is downloaded again; title, likes and playlists stay."
    / DE "Füge einen YouTube-Link zum richtigen Video ein. Die Tonspur wird neu geladen; Titel, Likes und Playlists
    bleiben."
  - current source line: "Current video:" + link to `https://www.youtube.com/watch?v={track.youtube_id}`
    (`target="_blank"`, `rel="noreferrer"`)
  - URL input (autofocus) and buttons Cancel / "Replace" (disabled while empty or sending)
  - submit → `POST /api/tracks/{id}/source` `{url}`; success → close, toast EN "Download of the new source started" /
    DE "Download der neuen Quelle gestartet", invalidate the track caches (same keys as `invalidateTrackCaches` in
    `tracks/mutations.ts`) and `["jobs"]`
  - error → translated `errorMessage` in the dialog; the dialog stays open
- Put the mutation as `useReplaceSource()` into `tracks/mutations.ts` next to the other track mutations.

## Files

- `frontend/src/tracks/ReplaceSourceDialog.tsx` (new)
- `frontend/src/tracks/TrackMenu.tsx`: menu item and dialog
- `frontend/src/tracks/mutations.ts`: `useReplaceSource`
- `frontend/src/tracks/replaceSource.test.tsx` (new)

## Acceptance criteria

- [ ] The menu of a `ready` track shows "Replace source"; for a `downloading` track it is disabled
- [ ] Submitting `https://youtu.be/dQw4w9WgXcQ` posts `{url}` to `/api/tracks/{id}/source`, closes the dialog and shows
      the toast
- [ ] A 409 `source_in_use` shows "Another track already uses this video." and the dialog stays open; a 400
      `same_source` shows "The track already uses this video."
- [ ] The dialog links the current video on YouTube
- [ ] German locale shows German texts
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No `prompt()`; use the dialog component.
- Do not show the action only to the importer or admins (decision 27).

## Report

- `frontend/src/tracks/ReplaceSourceDialog.tsx`: new dialog with current YouTube link, autofocused URL input, cancel/replace buttons, error display, success toast and cache invalidation via `useReplaceSource`.
- `frontend/src/tracks/TrackMenu.tsx`: added "Replace source" menu item after "Edit details" (disabled for `downloading`/`processing`) and mounted the dialog.
- `frontend/src/tracks/mutations.ts`: added `useReplaceSource()` posting `{url}` to `/api/tracks/{id}/source`, invalidating track caches and `["jobs"]`.
- `frontend/src/tracks/replaceSource.test.tsx`: new tests covering menu availability/disabled state, dialog link and autofocus, POST body, toast/close, `source_in_use`/`same_source` errors, stale error reset and German texts.

Checks:
- `scripts/check.sh backend`: green, ruff format/check and mypy clean, 555 passed, 1 deselected.
- `scripts/check.sh frontend`: green, typecheck clean, 337 tests passed, build succeeded.

Acceptance criteria:
- [x] The menu of a `ready` track shows "Replace source"; for a `downloading` track it is disabled
- [x] Submitting `https://youtu.be/dQw4w9WgXcQ` posts `{url}` to `/api/tracks/{id}/source`, closes the dialog and shows the toast
- [x] A 409 `source_in_use` shows "Another track already uses this video." and the dialog stays open; a 400 `same_source` shows "The track already uses this video."
- [x] The dialog links the current video on YouTube
- [x] German locale shows German texts
- [x] `scripts/check.sh` green

Deviations / open questions: added the German label "Aktuelles Video:" and "YouTube-Link" for the current-video line and input label (not specified in the task); no other deviations.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green (backend 555 passed, 1 deselected; frontend 346 passed; typecheck and build green). All acceptance criteria met, diff matches SPEC §3.7, §6.2 and appendix B/C; tests cover menu availability/disabled state, POST body, toast/close, `source_in_use` and `same_source` errors, current-video link, autofocus, stale error reset and German texts. No findings.

### Round 2 (DeepSeek, 2026-12-21)
Checks: `tasks/merge.sh 062` failed with exit code 3 (check red after merge with develop `ed03c9c`): `frontend/src/library/library.test.tsx:294` (`NewPlaylistDialog > posts the name and navigates to the new playlist`) expected location `/playlists/9`, received `/library`; full run 1 failed / 357 passed of 358. Rerunning only `src/library/library.test.tsx` passed (14/14), so the test is flaky under full-suite load.
- [x] `frontend/src/library/library.test.tsx:284-295` (`NewPlaylistDialog` > "posts the name and navigates to the new playlist"): the assertion reads the route before the post-create navigation has committed, so the merged result fails `scripts/check.sh` intermittently. Expected: wait for the location to become `/playlists/9` (e.g. `await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/playlists/9"))` instead of an immediate `getByTestId` after `findByTestId`) so the test is deterministic. Note this test is outside task 062's files; it is recorded here because `scripts/check.sh` on the merge result was red. — Fixed by waiting with `waitFor` for the location to become `/playlists/9` before asserting the posted body (and removed the now-redundant immediate assertion).

Rework 1: changed `frontend/src/library/library.test.tsx` to wait for `/playlists/9` with `waitFor` instead of asserting immediately, and updated this task file. `scripts/check.sh` green (backend 555 passed, 1 deselected; frontend 358 passed; typecheck and build green).

### Round 3 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green (backend 555 passed, 1 deselected, ruff/mypy clean; frontend 358 passed, typecheck and build green). Round 2 finding verified fixed: `frontend/src/library/library.test.tsx:292` now waits with `waitFor` for `/playlists/9` before asserting the posted body. Task 062 implementation unchanged since round 1; all acceptance criteria met, no findings.
