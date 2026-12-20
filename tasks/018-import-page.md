# 018 Frontend: import page with preview and live job list

Status: done
Depends on: 017, 013
Milestone: M1

## Goal

On `/import` users paste one or more links, see a preview per link (video or playlist, with the choice for
video+playlist links), confirm, and then follow their imports live, with translated errors and a retry button.

## Background

- SPEC §3.1–§3.3, §6.2 "Import", appendix B "Import". Playlist import is enabled by the backend in task 029; until then
  confirming a playlist shows the API error, which is fine.
- `?url=` on `/import` pre-fills the input and starts the preview at once (used by paste, search and share later).
- Preview flow: `splitLinks(text)`; for each link `POST /api/import/preview` one after another; show one card per link:
  - `video`: thumbnail (`thumbnail_url`, 16:9, rounded), editable title and artist (pre-filled), duration, channel,
    badge "Already in your library" when `existing_track_id`; checkbox "Import" (on)
  - `playlist`: title, channel, "N videos", list of entries (unavailable ones struck through and greyed),
    note "Only the first 500 videos are imported" when `truncated`
  - `needs_choice`: text "This link contains a video and a playlist." and two buttons "Only this video" / "Whole playlist"
    that re-run the preview with `mode`
  - preview error: translated `errorMessage`, card can be removed
  One "Import" button posts `POST /api/import` for every checked card (`mode` = the card kind; `title`/`artist` only when
  changed by the user), then clears the input and the cards.
- Job list (`GET /api/import/jobs?scope=mine`, key `["jobs", "mine"]`): newest first; per job: title, type icon, status
  badge, progress bar `(done + failed + skipped) / total`, report line ("48 of 50 imported, 2 unavailable, 0 failed" when
  finished), time. Expanding a job loads `["job", id]` and shows its items: title, status, progress bar while
  downloading, translated error (`errorMessage(item.error_code)`), attempts. "Retry failed" button when `failed > 0` →
  `POST /api/import/jobs/{id}/retry`.
- Track and job statuses are shown with translated labels.

## Files

- `frontend/src/lib/youtube.ts` (new): `looksLikeYoutubeUrl(text: string): boolean` (contains `youtube.com/`,
  `youtu.be/`, `music.youtube.com/` or `youtube-nocookie.com/`), `splitLinks(text: string): string[]` (trimmed non-empty
  lines, duplicates removed)
- `frontend/src/lib/format.ts` (new): `formatDuration(seconds: number | null): string` (`3:05`, `1:02:03`, null → `–`),
  `formatDateTime(iso: string, locale: Locale): string`, `formatRelative(iso: string, locale: Locale, now?: Date): string`
  (`Intl.RelativeTimeFormat`: seconds/minutes/hours/days)
- `frontend/src/import/ImportPage.tsx`, `frontend/src/import/PreviewCard.tsx`, `frontend/src/import/JobList.tsx`,
  `frontend/src/import/statusLabels.ts` (translated labels for track, job and item statuses) (new)
- `frontend/src/routes.tsx`: `/import` → `ImportPage`
- `frontend/src/lib/youtube.test.ts`, `frontend/src/lib/format.test.ts`, `frontend/src/import/import.test.tsx` (new)

## Acceptance criteria

- [x] `splitLinks(" a \n\nb\na ")` → `["a", "b"]`; `looksLikeYoutubeUrl("see https://youtu.be/x")` → true,
      `looksLikeYoutubeUrl("https://vimeo.com/1")` → false
- [x] `formatDuration(185)` → `3:05`, `formatDuration(3723)` → `1:02:03`, `formatDuration(null)` → `–`
- [x] Pasting two video links and clicking Preview shows two video cards with editable title/artist
- [x] A `needs_choice` answer shows both buttons; "Whole playlist" re-posts the preview with `mode: "playlist"`
- [x] Import sends `POST /api/import` with `mode: "video"` and, only when edited, `title`/`artist`
- [x] Job list shows the report line for a finished playlist job and the translated error of a failed item
      ("The video is private.")
- [x] Retry button posts to `/api/import/jobs/{id}/retry`
- [x] `/import?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ` triggers the preview automatically
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No target playlist selector yet (task 033).
- No global paste handler yet (task 037).

## Report

- Changed files:
  - `frontend/src/lib/youtube.ts`: YouTube URL detection and link splitting.
  - `frontend/src/lib/format.ts`: duration, date/time and relative time formatting.
  - `frontend/src/import/statusLabels.ts`: translated track, job and item status labels.
  - `frontend/src/import/PreviewCard.tsx`: video, playlist, choice and error preview cards.
  - `frontend/src/import/JobList.tsx`: live job list, progress, reports, expandable items and retry.
  - `frontend/src/import/ImportPage.tsx`: link input, sequential preview flow, import action and `?url=` auto preview.
  - `frontend/src/routes.tsx`: `/import` renders `ImportPage`.
  - `frontend/src/lib/youtube.test.ts`, `frontend/src/lib/format.test.ts`, `frontend/src/import/import.test.tsx`: tests.
- Checks: `scripts/check.sh`: green (backend 253 passed, frontend 40 passed, build green).
- Acceptance criteria:
  - [x] `splitLinks(" a \n\nb\na ")` → `["a", "b"]`; `looksLikeYoutubeUrl("see https://youtu.be/x")` → true, `looksLikeYoutubeUrl("https://vimeo.com/1")` → false
  - [x] `formatDuration(185)` → `3:05`, `formatDuration(3723)` → `1:02:03`, `formatDuration(null)` → `–`
  - [x] Pasting two video links and clicking Preview shows two video cards with editable title/artist
  - [x] A `needs_choice` answer shows both buttons; "Whole playlist" re-posts the preview with `mode: "playlist"`
  - [x] Import sends `POST /api/import` with `mode: "video"` and, only when edited, `title`/`artist`
  - [x] Job list shows the report line for a finished playlist job and the translated error of a failed item ("The video is private.")
  - [x] Retry button posts to `/api/import/jobs/{id}/retry`
  - [x] `/import?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ` triggers the preview automatically
  - [x] `scripts/check.sh` green
- Deviations: none.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 253 passed, frontend 40 passed, build green
- No findings. All acceptance criteria are implemented and covered by tests; diff matches SPEC §3.1–§3.3, §6.2 and appendix B/C. `jobs`/`job` queries integrate with the existing `applyServerEvent` SSE invalidation for live updates. No files changed outside the task list, no new dependencies.
