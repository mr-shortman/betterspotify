# 060 Frontend: Spotify review candidate panel (pick, search again, paste link)

Status: done
Depends on: 059
Milestone: M4

## Goal

Expanding a track on the review page shows all YouTube candidates with score and breakdown. The user picks one or
"Don't import", searches again with an editable query, or pastes a YouTube link.

## Background

- SPEC §3.6 "Score" and "Review actions", §6.2 "Spotify review", appendix B (PATCH track, POST search, POST link).
- `SpotifyCandidatePanel.tsx` gets `importId`, `track: SpotifyImportTrack` and `disabled: boolean` (true when the import
  is `imported`) and is rendered as the `children` of `SpotifyTrackRow` (task 059).
- Candidate list: a radio group (`role="radiogroup"`, label = the Spotify title) in the order the API sends (score desc):
  - each option: thumbnail (`youtubeThumbnail`), video title, channel, duration, `ScoreBadge`, "In library" when
    `existing_track_id`, source label "Your link" for `link`; breakdown line
    "Title {title}/45 · Artist {artist}/25 · Duration {duration}/20 · Channel {channel}/10", plus
    " · −{penalty} ({penalty_words joined with ', '})" when `penalty > 0`; a link "Open on YouTube"
    (`youtubeWatchUrl`, `target="_blank"`, `rel="noreferrer"`)
  - last option "Don't import this track" (value null)
  - choosing an option → `PATCH /api/spotify-imports/{importId}/tracks/{track.id}` `{selected_youtube_id}`
- "Search again": a text input prefilled with `track.query` (empty when null; placeholder "Artist - Title") and a
  button → `POST …/tracks/{id}/search` with `{query}` (`{}` when the input is blank). While it runs, show a spinner and
  disable the panel.
- "Paste a YouTube link": a text input and a button "Use this video" → `POST …/tracks/{id}/link` `{url}`; clear the
  input on success.
- Every successful response is a `SpotifyImportTrack`: write it into `["spotify-import", importId]` (replace that track,
  `setQueryData`) so the row updates at once; the server events do the same later, which is fine.
- Errors are shown translated below the action that failed (`errorMessage`).
- With `disabled` everything is read-only (radios and buttons disabled, no requests).
- `track.search_status === "pending"` with no candidates: show "Searching…" instead of the list, but the search-again
  and link inputs are usable.
- All texts EN + DE via `defineMessages`.

## Files

- `frontend/src/import/SpotifyCandidatePanel.tsx` (new)
- `frontend/src/import/SpotifyReviewPage.tsx`: render the panel inside the expanded row
- `frontend/src/import/spotifyCandidates.test.tsx` (new)

## Acceptance criteria

- [x] Expanding a track with 3 candidates (scores 92, 65, 30; the 65 one has `penalty: 25`, `penalty_words: ["live"]`)
      shows 3 options plus "Don't import this track", the breakdown "Title 41/45 · …" and "−25 (live)"
- [x] Choosing the second option sends `PATCH` with its `youtube_id`; choosing "Don't import" sends
      `{"selected_youtube_id": null}`; the row summary updates from the response
- [x] Search again with `"duran duran wolf"` posts `{query: "duran duran wolf"}`; with an empty input posts `{}`
- [x] Pasting `https://youtu.be/dQw4w9WgXcQ` posts `{url}` to `…/link`; a 422 `video_unavailable` shows "The video is
      unavailable or was removed."
- [x] "Open on YouTube" links to `https://www.youtube.com/watch?v=<id>`
- [x] For an `imported` import the radios and buttons are disabled
- [x] German locale shows German texts
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No embedded YouTube player or audio preview.
- No new UI primitives beyond what `src/ui/` has (native radio inputs are fine).

## Report

- `frontend/src/import/SpotifyCandidatePanel.tsx`: new candidate panel with radio group (candidates plus "Don't import this track"), score breakdowns with penalty, "Open on YouTube", "In library"/"Your link" labels, search-again and paste-link forms, translated errors, pending state and disabled state; successful responses replace the track in `["spotify-import", importId]` with `setQueryData`.
- `frontend/src/import/SpotifyReviewPage.tsx`: renders the candidate panel as the expanded row children with `detail.id` and `disabled` for `imported`.
- `frontend/src/import/spotifyCandidates.test.tsx`: tests candidate rendering and breakdown, picking and clearing selection with row summary update, search again with query and empty body, pasted link and 422 error, disabled imported state, pending state, and German texts.

Checks:
- `scripts/check.sh`: green, backend 555 passed (1 deselected), frontend 358 passed, build succeeded.

Acceptance criteria:
- [x] Expanding a track with 3 candidates shows 3 options plus "Don't import this track", the breakdown and `−25 (live)`.
- [x] Choosing the second option sends `PATCH` with its `youtube_id`; choosing "Don't import" sends `{"selected_youtube_id": null}`; the row summary updates from the response.
- [x] Search again posts `{query: "duran duran wolf"}` and `{}` for an empty input.
- [x] Pasting `https://youtu.be/dQw4w9WgXcQ` posts `{url}` to `…/link`; a 422 `video_unavailable` shows the translated error.
- [x] "Open on YouTube" links to `https://www.youtube.com/watch?v=<id>` with `target="_blank"` and `rel="noreferrer"`.
- [x] For an `imported` import the radios, inputs and buttons are disabled.
- [x] German locale shows German texts.
- [x] `scripts/check.sh` is green.

Deviations and open questions:
- The panel is also disabled while any pick/search/link request is pending to avoid overlapping requests; the spinner appears while a search runs.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 358 passed, build succeeded

No findings. All acceptance criteria are met and covered by tests: candidate rendering with score breakdown and
penalty, pick/don't-import PATCH bodies and row summary update, search-again query and empty body, pasted link with
translated 422 error and input clearing, Open on YouTube attributes, disabled imported state, pending state, and German
texts. Only the task's named files were changed.
