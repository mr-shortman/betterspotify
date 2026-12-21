# 061 Frontend: start Spotify imports from the import page (link, CSV, list)

Status: done
Depends on: 059
Milestone: M4

## Goal

On `/import` a pasted Spotify playlist link becomes a Spotify card, "Upload Spotify CSV" uploads an export file, and a
list shows the user's Spotify imports with their status. Starting an import opens its review page.

## Background

- SPEC §3.6, §6.2 "Import", appendix B (POST link, POST csv, GET list, DELETE).
- Preview (`previewText`): a line where `looksLikeSpotifyUrl(line)` is true does **not** call `/api/import/preview`; it
  becomes a card `{ id, url, kind: "spotify", checked: true }`. The card shows "Spotify playlist", the URL, and the hint
  "The tracks are searched on YouTube. You review the matches before anything is downloaded." and a checkbox like the
  other cards. YouTube lines work as before.
- Import (`handleImport`): for every checked Spotify card `POST /api/spotify-imports {url}` (YouTube cards as before).
  Errors are collected like today. When exactly one Spotify import was created and there was no error, navigate to
  `/import/spotify/{id}`; otherwise stay and invalidate `["spotify-imports"]`.
- "Upload Spotify CSV" (secondary button next to Preview/Import) opens a hidden `<input type="file" accept=".csv,text/csv">`;
  the chosen file is posted as `FormData` (`file`) to `/api/spotify-imports/csv`; success → navigate to
  `/import/spotify/{id}`; errors (`invalid_csv`, `too_large`, `empty_playlist`) are shown translated under the buttons.
  A short help text below: "Private playlists and Liked Songs: export them as CSV (e.g. with Exportify) and upload the
  file."
- `SpotifyImportList.tsx` (new section between the input area and `JobList`, heading "Spotify imports", hidden when
  the list is empty): `GET /api/spotify-imports`, key `["spotify-imports"]`; per import: name, source label, status
  text ("Searching {searched}/{total}", "Ready for review", "Imported"), created time (`formatDateTime`), a link
  "Open" to `/import/spotify/{id}`, and a delete icon button with `ConfirmDialog` (same text as on the review page) →
  `DELETE` → invalidate `["spotify-imports"]`. Live updates come from the `spotify_import` event (task 058).
- Textarea placeholder: EN "One YouTube or Spotify playlist link per line", DE "Ein YouTube- oder Spotify-Playlist-Link
  pro Zeile".
- All texts EN + DE via `defineMessages`.

## Files

- `frontend/src/import/ImportPage.tsx`, `frontend/src/import/PreviewCard.tsx` (new card kind `spotify`)
- `frontend/src/import/SpotifyImportList.tsx` (new)
- `frontend/src/import/import.test.tsx`: new cases

## Acceptance criteria

- [x] Previewing a Spotify playlist link and a YouTube link calls `/api/import/preview` only for the YouTube link and
      shows a Spotify card with the hint text
- [x] Import with one checked Spotify card posts `{url}` to `/api/spotify-imports` and navigates to
      `/import/spotify/{id}` of the response; a 404 `spotify_playlist_not_found` is shown translated and nothing
      navigates
- [x] Uploading a CSV posts `FormData` with `file` to `/api/spotify-imports/csv` and navigates to the review page; a 400
      `invalid_csv` shows "This CSV file has no title and artist columns."
- [x] The Spotify imports list shows "Searching 3/10" for a searching import and an "Open" link to its review page;
      delete asks via the dialog and sends `DELETE`
- [x] `/import?url=https%3A%2F%2Fopen.spotify.com%2Fplaylist%2F37i9dQZF1DX4UtSsGT1Sbe` shows the Spotify card
- [x] German locale shows German texts
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change the YouTube preview/import behaviour.
- No Spotify handling on the search page or the share target (out of scope).

## Report

Changed files:
- `frontend/src/import/ImportPage.tsx`: Spotify links become local cards without preview calls, checked Spotify cards create imports and navigate to the review page when exactly one succeeds, CSV upload via hidden file input posts FormData, and `SpotifyImportList` is rendered above `JobList`.
- `frontend/src/import/PreviewCard.tsx`: new `spotify` card kind showing "Spotify playlist", URL, hint and import checkbox.
- `frontend/src/import/SpotifyImportList.tsx` (new): lists own Spotify imports with source, status, created time, "Open" link and delete confirmation/invalidation, hidden when empty.
- `frontend/src/import/import.test.tsx`: tests for Spotify/YouTube preview selection, `?url=` Spotify card, Spotify import navigation and 404 error, CSV success and `invalid_csv` error, import list/delete dialog, and German texts.

Checks:
- `scripts/check.sh`: green, backend 555 passed (1 deselected), frontend 357 passed, typecheck and build green.

Acceptance criteria:
- [x] Previewing a Spotify playlist link and a YouTube link calls `/api/import/preview` only for the YouTube link and shows a Spotify card with the hint text.
- [x] Import with one checked Spotify card posts `{url}` to `/api/spotify-imports` and navigates to `/import/spotify/{id}` of the response; a 404 `spotify_playlist_not_found` is shown translated and nothing navigates.
- [x] Uploading a CSV posts `FormData` with `file` to `/api/spotify-imports/csv` and navigates to the review page; a 400 `invalid_csv` shows "This CSV file has no title and artist columns."
- [x] The Spotify imports list shows "Searching 3/10" for a searching import and an "Open" link to its review page; delete asks via the dialog and sends `DELETE`.
- [x] `/import?url=https%3A%2F%2Fopen.spotify.com%2Fplaylist%2F37i9dQZF1DX4UtSsGT1Sbe` shows the Spotify card.
- [x] German locale shows German texts.
- [x] `scripts/check.sh` green.

Deviations: none. Open questions: none.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 357 passed (41 files), typecheck and build green
- [x] Preview of Spotify + YouTube link: only the YouTube link posts to `/api/import/preview`; Spotify card shows label, URL, hint and checkbox. Tested.
- [x] Spotify import posts `{url}`, navigates to `/import/spotify/9`; 404 `spotify_playlist_not_found` shows translated error and stays on `/import`. Tested.
- [x] CSV upload posts `FormData` with `file`, navigates to `/import/spotify/12`; 400 `invalid_csv` shows the English message. Tested.
- [x] List shows heading, name, source, "Searching 3/10", created time, "Open" link to `/import/spotify/5`, delete confirmation dialog with same text as review page, then `DELETE`. Tested.
- [x] `/import?url=<spotify>` shows the Spotify card without calling preview. Tested.
- [x] German texts for placeholder, buttons, help, list statuses/labels and dialog. Tested.
- [x] Diff limited to named files; no dependency changes; no hard-coded UI strings; SPEC §3.6/appendix B/C names and statuses match.

No findings.

