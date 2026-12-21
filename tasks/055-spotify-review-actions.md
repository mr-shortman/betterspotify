# 055 Spotify review: pick a candidate, search again, paste a YouTube link

Status: done
Depends on: 054
Milestone: M4

## Goal

On a Spotify import the owner can change the selected video of a track (or select none), search again with an
optional own query, and add a pasted YouTube video as a selected candidate.

## Background

- SPEC §3.6 "Review actions", appendix B "Spotify imports" (PATCH track, POST search, POST link), appendix C
  (`not_a_candidate`, `spotify_import_done`).
- Common to all three endpoints: `imp = get_own_import(...)`; the track row must belong to `imp`, else 404
  `spotify_import_not_found`; `imp.status == "imported"` → 409 `spotify_import_done`. They are allowed while the import
  is still `searching` (a row handled here is no longer `pending`, so the matcher skips it).
- After a change: `refresh_spotify_import(imp)`, commit, publish `spotify_import_track` and `spotify_import` (same
  payloads as the matcher, `user_id = imp.user_id`); response is the row's `SpotifyImportTrackOut`. If the matcher's
  event code is not reusable from the API, move it into `spotify_import.py` as
  `publish_spotify_events(events: EventPublisher, db: Session, imp: SpotifyImport, row: SpotifyImportTrack) -> None` and
  use it in both places.
- `PATCH …/tracks/{track_id}` `{selected_youtube_id: str | None}`: None clears the selection; a value must be the
  `youtube_id` of one of the row's candidates, else 400 `not_a_candidate`.
- `POST …/tracks/{track_id}/search` `{query?: str}`: `search_candidates(db, downloader, row, body.query or None)` from
  task 054, synchronously in the request (one search, a few seconds). A blank query means the default query. With a
  query given, no known-match shortcut. A search error is stored on the row (`failed`, `error_code`) and the response is
  still 200 with that row.
- `POST …/tracks/{track_id}/link` `{url}`: `parse_youtube_url(url)` (`UrlError` → 400 with its code); `needs_choice`
  → use its `video_id`; `playlist` → 400 `unsupported_url`. `get_video_info(downloader, cache, video_id)` from
  `importer.py` (the preview cache; `DownloadError` → 422 with its code). `candidate_dict(info, row, "link")`; drop an
  existing candidate with the same `youtube_id`; add the new one; sort by score desc (stable); select it (whatever its
  score); `search_status="done"`, `error_code=None`.

## Files

- `backend/src/betterspotify/spotify_import.py`: `get_own_track(imp, track_id) -> SpotifyImportTrack`,
  `select_candidate(row, youtube_id)`, `add_link_candidate(db, downloader, cache, row, url)`, the event helper if moved
- `backend/src/betterspotify/api/spotify_imports.py`: the three endpoints (`get_downloader` / `get_preview_cache` from
  `api/imports.py` may be imported)
- `backend/src/betterspotify/spotify_matcher.py`: only if the event helper moves
- `backend/tests/test_spotify_review.py` (new)

## Acceptance criteria

- [x] PATCH with the `youtube_id` of the second candidate → 200, `selected_youtube_id` is that id; with `null` →
      `null`; with an id that is not a candidate → 400 `not_a_candidate`
- [x] POST search `{"query": "duran duran wolf official"}` → the fake search is called with exactly that query; the
      row's candidates are replaced, `query` is stored, the best one ≥ 60 is selected
- [x] POST search `{}` on a row with a `spotify_track_id` that has a known match → the known candidate, no search
      call; POST search `{"query": "x"}` on the same row → the fake search is called with `x`
- [x] POST search whose fake raises `DownloadError("network_error", …)` → 200, `search_status: "failed"`,
      `error_code: "network_error"`, old candidates still there
- [x] POST link `https://youtu.be/dQw4w9WgXcQ` with a fake video scoring 20 → the candidate has `source: "link"` and is
      selected; POST link with a playlist URL → 400 `unsupported_url`; unknown video → 422 `video_unavailable`
- [x] A later search on that row keeps the link candidate and its selection
- [x] Each action on an `imported` import → 409 `spotify_import_done`; on another user's import → 404
- [x] On a `searching` import whose only pending row gets a link, the import becomes `review` and a `spotify_import`
      event is published
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No confirm/import yet (task 056).
- No free YouTube search endpoint outside a Spotify import track (decision 24).

## Report

Changed files:
- `backend/src/betterspotify/spotify_import.py`: added `get_own_track`, `select_candidate`, `add_link_candidate`, request models for track selection/search, and `publish_spotify_events`; keeps the search/link candidate logic next to the existing matching helpers.
- `backend/src/betterspotify/spotify_matcher.py`: replaced its private event publishing methods with `publish_spotify_events` from `spotify_import.py`.
- `backend/src/betterspotify/api/spotify_imports.py`: added PATCH select, POST search and POST link endpoints with ownership/imported checks, commit and event publishing.
- `backend/tests/test_spotify_review.py`: new tests covering selection, search queries/known matches/errors, link candidates and validation, imported/foreign imports and searching-to-review event publication.

Checks:
- `scripts/check.sh`: green, backend 514 passed (1 deselected), mypy/ruff green, frontend typecheck/tests 278 passed/build green.

Acceptance criteria:
- [x] PATCH second candidate / null / non-candidate: covered by `test_patch_selects_second_candidate_null_and_rejects_unknown` (200 with candidate id, 200 with null, 400 `not_a_candidate`).
- [x] POST search with explicit query calls fake with exactly that query, replaces candidates, stores query, selects best >= 60: covered by `test_search_with_own_query_replaces_candidates_and_selects_best`.
- [x] POST search `{}` uses known match without search, explicit query searches: covered by `test_search_empty_body_uses_known_match_and_query_skips_it`.
- [x] Search error returns 200, stores `failed`/`network_error`, keeps old candidates: covered by `test_search_error_returns_200_and_keeps_old_candidates`.
- [x] POST link adds selected `source: "link"` candidate scoring 20; playlist URL 400 `unsupported_url`; unknown video 422 `video_unavailable`: covered by `test_link_adds_selected_candidate_and_rejects_playlist_and_unknown`.
- [x] Later search keeps link candidate and selection: covered by `test_later_search_keeps_link_candidate_and_selection`.
- [x] Imported import returns 409 `spotify_import_done`; other user's import 404 for all actions: covered by `test_review_actions_refuse_imported_import` and `test_review_actions_hide_other_users_import`.
- [x] Link on searching import with only pending row moves to `review` and publishes `spotify_import` event: covered by `test_link_on_only_pending_track_moves_import_to_review_and_publishes`.
- [x] `scripts/check.sh` green.

Deviations and open questions: none.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 514 passed (1 deselected), frontend 278 passed, ruff/mypy/typecheck/build green
- No findings. All acceptance criteria are met and verified by tests: candidate selection and `not_a_candidate`, search with own query and known-match shortcut, search error handling with candidates retained, link candidate addition/selection and URL/error validation, retention of link candidate and selection across later searches, ownership and imported-import guards on all three endpoints, and searching-to-review transition with event publication. Diff stays within the named files and matches SPEC §3.6 and appendices A/B/C; the event helper was moved into `spotify_import.py` and reused by the matcher.
