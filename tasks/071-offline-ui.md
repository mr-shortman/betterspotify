# 071 Offline downloads: switch, settings section

Status: done
Depends on: 070
Milestone: M5

## Goal

Users download a playlist or their liked songs with a button, see the progress, and manage the used space in the settings.

## Background

- SPEC §5.1, §6.2 "Settings". State and actions come from `offline/store.ts` and `offline/sync.ts` (task 069).
- `offline/DownloadButton.tsx` (new), props `{ source: OfflineSource }` (the page passes its current tracks): a `Button` (secondary) with
  the icon `CircleArrowDown`; not rendered when `offlineSupported()` is false.
  - Off: EN "Download" / DE "Herunterladen", disabled while offline or without ready tracks. Click → `enableSource`, toast EN
    "Downloading. Keep the app open until it is done." / DE "Wird heruntergeladen. Lass die App offen, bis es fertig ist."
  - On, tracks missing: "{done}/{total}" (ready tracks of this source) and `aria-label` EN "Downloading, {done} of {total}" / DE
    "Wird heruntergeladen, {done} von {total}".
  - On, complete: EN "Downloaded" / DE "Heruntergeladen". `aria-pressed` = on.
  - Click while on → `ConfirmDialog` EN "Remove download" / "The tracks are deleted from this device. The playlist stays." / DE
    "Download entfernen" / "Die Titel werden von diesem Gerät gelöscht. Die Playlist bleibt." → `disableSource`.
  - While on, when the ready track ids passed in change → `syncOffline()` (effect; not on the first render).
- Used in `PlaylistPage` (next to "Shuffle") and in `LikedTab` (right of the sort select; with all liked tracks, not the filtered
  ones).
- `offline/DownloadsSection.tsx` (new) in `SettingsPage` between "Playback" and "Password", not rendered without support:
  - Heading EN "Downloads on this device" / DE "Downloads auf diesem Gerät"
  - Used space: sum of `bytes` with `formatBytes`; with `navigator.storage?.estimate` also the free space (`quota − usage`):
    EN "{used} used, {free} free" / DE "{used} belegt, {free} frei"
  - Status line: `syncing` → EN "Downloading, {missing} tracks left" / DE "Wird heruntergeladen, noch {missing} Titel"; `paused` →
    EN "Paused, no connection" / DE "Pausiert, keine Verbindung"; `full` → EN "The device is full. Free some space or
    remove downloads." / DE "Das Gerät ist voll. Schaffe Platz oder entferne Downloads."
  - One row per source: name ("Liked songs" / "Favoriten" for `liked`), "{done}/{total}", remove button (same confirm)
  - Empty: EN "Nothing downloaded. Use “Download” on a playlist or your liked songs." / DE "Nichts heruntergeladen. Nutze
    „Herunterladen“ bei einer Playlist oder deinen Favoriten."
  - Hint: EN "Downloads run only while the app is open." / DE "Downloads laufen nur, solange die App offen ist."
  - Button EN "Delete all downloads" / DE "Alle Downloads löschen" (danger, with `ConfirmDialog`) → `clearOffline()`
- Status changes to `full` → toast with the "device is full" text (once per change): small component
  `offline/OfflineToasts.tsx` that renders nothing and has the effect, mounted in `AppLayout`.
- All texts via `defineMessages`.

## Files

- New: `frontend/src/offline/DownloadButton.tsx`, `frontend/src/offline/DownloadsSection.tsx`,
  `frontend/src/offline/OfflineToasts.tsx`, `frontend/src/offline/offlineUi.test.tsx`
- `frontend/src/playlists/PlaylistPage.tsx`, `frontend/src/library/LikedTab.tsx`, `frontend/src/settings/SettingsPage.tsx`,
  `frontend/src/layout/AppLayout.tsx`

## Acceptance criteria

- [x] No Cache Storage → neither button nor settings section is rendered; existing page tests pass unchanged
- [x] "Download" on a playlist with 2 ready and 1 pending track → source `playlist:{id}` enabled, toast shown, label "1/2" while one
      is missing, then "Downloaded"
- [x] Clicking the active button asks first; confirm removes the source, cancel does not
- [x] In the liked tab a text filter does not change what is downloaded
- [x] The settings show the sum of the sizes, one row per source, the status texts for `syncing`, `paused` and `full`, and "Delete
      all downloads" empties everything after the confirm
- [x] Status `full` shows one toast
- [x] German locale shows German texts
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No download action for single tracks, albums or artists (decision 32).
- No size limit setting (decision 33).

## Report

- `frontend/src/offline/DownloadButton.tsx` (new): download switch with progress, confirm dialog for removal, start toast and resync on ready-id changes.
- `frontend/src/offline/DownloadsSection.tsx` (new): settings section with used/free space, status lines, source rows with remove buttons, empty state, hint and delete-all confirmation.
- `frontend/src/offline/OfflineToasts.tsx` (new): renders nothing and shows the device-full toast once per status change.
- `frontend/src/offline/offlineUi.test.tsx` (new): component tests for unsupported devices, download flow, confirm/cancel, liked filter, settings texts, full toast and German locale.
- `frontend/src/playlists/PlaylistPage.tsx`: added the download button next to Shuffle.
- `frontend/src/library/LikedTab.tsx`: added the download button next to the sort select using all liked tracks.
- `frontend/src/settings/SettingsPage.tsx`: inserted the downloads section between Playback and Password.
- `frontend/src/layout/AppLayout.tsx`: mounted the offline toast component.

Checks:
- `scripts/check.sh`: green, backend 555 passed (1 deselected), frontend 417 passed, build green.

Acceptance criteria:
- [x] No Cache Storage → neither button nor settings section is rendered; existing page tests pass unchanged (explicit test and full suite green).
- [x] "Download" on a playlist with 2 ready and 1 pending track → source `playlist:{id}` enabled, toast shown, label "1/2" while one is missing, then "Downloaded" (tested through `PlaylistPage`).
- [x] Clicking the active button asks first; confirm removes the source, cancel does not (tested).
- [x] In the liked tab a text filter does not change what is downloaded (tested).
- [x] The settings show the sum of the sizes, one row per source, the status texts for `syncing`, `paused` and `full`, and "Delete all downloads" empties everything after the confirm (tested).
- [x] Status `full` shows one toast (tested for each status change).
- [x] German locale shows German texts (tested for button/confirm and settings section).
- [x] `scripts/check.sh` green.

Notes:
- The row remove button and the confirm action use "Remove" / "Entfernen"; "Delete all downloads" has a short German/English confirmation message and the same label as its confirm action. No deviations from the task.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 417 passed, build green
No findings.

