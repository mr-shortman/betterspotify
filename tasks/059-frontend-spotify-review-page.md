# 059 Frontend: Spotify review page (list, selected match, confirm, delete)

Status: done
Depends on: 058
Milestone: M4

## Goal

`/import/spotify/:id` shows a Spotify import live while it is searched: every Spotify track with its selected YouTube
match and score label, a filter for tracks that need attention, and the "Import N tracks" button that confirms the
import and opens the new playlist.

## Background

- SPEC §3.6, §6.2 "Spotify review", appendix B "Spotify imports" (GET detail, DELETE, confirm). Data:
  `GET /api/spotify-imports/{id}` with key `["spotify-import", id]`; live updates come from the server events (task
  058), so no polling.
- Header: cover (`cover_url`, square, placeholder when null), name, source label ("Spotify link" / "CSV file"), status:
  - `searching`: "Searching on YouTube… {searched} of {total}" with a progress bar (reuse the look of `JobList`'s bar)
  - `review`: "Ready for review"
  - `imported`: "Imported" and a link "Open playlist" to `/playlists/{playlist_id}` (when not null)
  - `truncated`: note "Only the first 500 tracks are used."
- Summary line: "{good} good · {check} to check · {none} without match" (counts over tracks: selected candidate's
  `scoreLevel` good / check-or-poor (a manually selected poor one counts as "to check") / no selection).
- Filter (two toggle buttons): "All" (default) and "Needs attention" = tracks without selection, with
  `search_status: "failed"`, or whose selected candidate scores < `GOOD_SCORE`.
- Track row (`SpotifyTrackRow.tsx`), one per track in position order:
  - left: position + 1, Spotify title, artists joined with ", ", album, duration (`formatDuration` of ms / 1000)
  - right: `pending` → spinner and "Searching…"; `failed` → translated `errorMessage(error_code)`; selected candidate →
    thumbnail (`youtubeThumbnail`), video title, channel, duration, `ScoreBadge`, and "In library" when
    `existing_track_id` is set; no selection → "No match selected" (muted)
  - the row has an expand button (`aria-expanded`) that renders `children` below it; task 060 puts the candidate panel
    there. In this task the expanded area is empty.
- `ScoreBadge.tsx`: shows the score number and the label "Good" / "Check" / "Poor"; colours: good green (`text-accent`
  style), check amber, poor red; `source: "known"` shows "Known match" instead of the label.
- Footer (sticky at the bottom of the content, above the mobile player): "Import {n} tracks" (n = tracks with a
  selection), disabled while `searching`, when n = 0, or when `imported`. Click → `POST /api/spotify-imports/{id}/confirm`
  → invalidate `["jobs"]`, `["playlists"]`, `["spotify-imports"]`, `["spotify-import", id]` and navigate to
  `/playlists/{playlist_id}` of the returned job. Errors are shown translated next to the button.
- "Delete" (ghost button in the header) → `ConfirmDialog` "Delete this Spotify import? Playlists and tracks that were
  already imported stay." → `DELETE` → invalidate `["spotify-imports"]` → navigate to `/import`.
- All texts EN + DE via `defineMessages`.

## Files

- `frontend/src/import/SpotifyReviewPage.tsx` (new), `frontend/src/import/SpotifyTrackRow.tsx` (new),
  `frontend/src/import/ScoreBadge.tsx` (new)
- `frontend/src/routes.tsx`: `import/spotify/:id` → `SpotifyReviewPage`
- `frontend/src/import/spotifyReview.test.tsx` (new): `renderWithProviders(<SpotifyReviewPage />, { route:
  "/import/spotify/7", path: "/import/spotify/:id" })` with `mockFetch`

## Acceptance criteria

- [x] A `searching` import with `searched: 1, total: 3` shows "1 of 3" and a disabled import button; pending rows show
      "Searching…"
- [x] A `review` import with 3 tracks (selected 92, selected 65, none) shows the badges "Good" and "Check", "No match
      selected", the summary "1 good · 1 to check · 1 without match" and "Import 2 tracks"
- [x] "Needs attention" hides the 92-point track and shows the other two
- [x] A failed track shows the translated error (e.g. `bot_detected`)
- [x] Import posts to `/api/spotify-imports/7/confirm` and navigates to `/playlists/{playlist_id}`; a 409
      `spotify_import_not_ready` shows "The search is still running."
- [x] An `imported` import shows "Imported", the playlist link and a disabled import button
- [x] Delete asks via the dialog, sends `DELETE` and navigates to `/import`
- [x] German locale shows German texts
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No candidate list, search again or link input yet (task 060).
- No `alert`/`confirm`; use `ConfirmDialog`. No polling (`refetchInterval`).

## Report

Changed files:
- `frontend/src/import/SpotifyReviewPage.tsx` (new): header with cover, source, status/progress, truncation note and delete action; summary counts, All/Needs attention filter, sticky footer with confirm and translated errors; delete confirmation dialog and navigation.
- `frontend/src/import/SpotifyTrackRow.tsx` (new): track row with position, Spotify metadata, duration, pending/failed/selected/none state, thumbnail, ScoreBadge, "In library" hint and expandable area for task 060.
- `frontend/src/import/ScoreBadge.tsx` (new): score number and good/check/poor/known label with accent, amber and red colouring.
- `frontend/src/routes.tsx`: registered `import/spotify/:id` → `SpotifyReviewPage`.
- `frontend/src/import/spotifyReview.test.tsx` (new): component tests for search progress, review summary and badges, attention filter, failed track error, confirm navigation and 409 error, imported state, delete flow and German locale.

Checks:
- `scripts/check.sh`: green, backend 555 passed (1 deselected), frontend 337 passed, typecheck and build green.

Acceptance criteria:
- [x] A `searching` import with `searched: 1, total: 3` shows "1 of 3" and a disabled import button; pending rows show "Searching…".
- [x] A `review` import with 3 tracks (selected 92, selected 65, none) shows badges "Good" and "Check", "No match selected", summary "1 good · 1 to check · 1 without match" and "Import 2 tracks".
- [x] "Needs attention" hides the 92-point track and shows the other two.
- [x] A failed track shows the translated error (e.g. `bot_detected`).
- [x] Import posts to `/api/spotify-imports/7/confirm` and navigates to `/playlists/{playlist_id}`; a 409 `spotify_import_not_ready` shows "The search is still running."
- [x] An `imported` import shows "Imported", the playlist link and a disabled import button.
- [x] Delete asks via the dialog, sends `DELETE` and navigates to `/import`.
- [x] German locale shows German texts.
- [x] `scripts/check.sh` green.

Deviations: none. Open questions: none.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 337 passed

- No findings.
