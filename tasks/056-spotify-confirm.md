# 056 Spotify review: confirm → playlist and import job

Status: done
Depends on: 055
Milestone: M4

## Goal

`POST /api/spotify-imports/{id}/confirm` turns a reviewed Spotify import into a new private playlist and one import
job: selected videos that are already in the library are reused, new ones are created as pending tracks with Spotify
metadata and downloaded by the worker. Confirmed picks are remembered for later imports.

## Background

- SPEC §3.6 "Confirm", appendix B (confirm row), appendix C (`spotify_import_not_ready`, `spotify_import_done`,
  `nothing_selected`), decisions 29 and 30. Compare `_create_playlist_import` in `importer.py`, which does the same for
  YouTube playlists; follow its structure.
- Checks in this order: `get_own_import` (404); status `imported` → 409 `spotify_import_done`; status `searching` → 409
  `spotify_import_not_ready`; no row with `selected_youtube_id` → 400 `nothing_selected`.
- `confirm_spotify_import(db, user, imp) -> tuple[ImportJob, list[Track]]` in `spotify_import.py`:
  - Playlist: `Playlist(owner_id=user.id, name=imp.name[:100] or "Spotify playlist", visibility="private",
    source_spotify_playlist_id=imp.spotify_playlist_id, created_at/updated_at=utcnow())`.
  - Job: `ImportJob(user_id=user.id, url=imp.url, type="playlist", title=imp.name, status="queued",
    playlist_id=playlist.id, created_at=utcnow())`.
  - For each row with a selection, in `position` order, `item_position` counting 0, 1, 2, … over these rows only;
    `cand` = the selected candidate dict:
    - track with that `youtube_id` does not exist → new `Track(youtube_id, title=row.title,
      artist=get_or_create_artist(db, row.artists[0]), album=get_or_create_album(db, artist, row.album, row.year) if
      row.album else None, year=row.year, duration_s=round(row.duration_ms / 1000) if row.duration_ms else
      cand["duration_s"], status="pending", needs_metadata=False, source_title=cand["title"],
      source_channel=cand["channel"], added_by=user.id, added_at=utcnow())` → item `queued`
    - exists and `failed` → reset to `pending`, errors cleared → item `queued`
    - exists otherwise → item `reused`
    - the same `youtube_id` picked twice: the second row is `reused` (remember tracks in a dict as the importer does)
    - `ImportJobItem(job_id, position=item_position, youtube_id, title=row.title, track_id, status)`
    - `row.spotify_track_id` set → upsert `SpotifyTrackMatch(spotify_track_id, youtube_id, updated_at=utcnow())`
      (a later pick overwrites the earlier one)
  - `add_tracks(db, playlist, track_ids_in_order, user)` (duplicates are skipped there), `refresh_job(job)`,
    `reindex_tracks` for created tracks, `imp.status = "imported"`, `imp.job_id`, `imp.playlist_id`, commit.
- Endpoint (status 201, `JobDetailOut`): like `create_import_job` in `api/imports.py`: publish `job`, one `track` event
  per created or reset track, `worker.wake()`; additionally the `spotify_import` event for `imp`.
- Rows without a selection are not imported and create no job item (the review page shows them).

## Files

- `backend/src/betterspotify/spotify_import.py`: `confirm_spotify_import`
- `backend/src/betterspotify/api/spotify_imports.py`: `POST /{import_id}/confirm`
- `backend/tests/test_spotify_confirm.py` (new)

## Acceptance criteria

- [x] An import in `review` with 4 rows: row 0 selects a new video, row 1 a video that is a `ready` library track,
      row 2 nothing, row 3 a video of a `failed` library track → 201; job `type: "playlist"`, `url` = the import's url,
      `title` = import name, items at positions 0–2 with statuses `queued`, `reused`, `queued`; a new private playlist
      named like the import with `source_spotify_playlist_id` set, entries in that order (3 tracks); the import is
      `imported` with `job_id` and `playlist_id`
- [x] The new track has title, artist, album and year from the Spotify row, `needs_metadata` false, `source_title` /
      `source_channel` from the candidate; it is findable by title through FTS search
- [x] After `worker.run_until_idle()` (fake downloader) the job is `done` and the new track keeps its Spotify title
      (the full-info metadata heuristic did not overwrite it)
- [x] Two rows selecting the same video → items `queued` and `reused`, the playlist contains the track once
- [x] `spotify_track_matches` holds one row per confirmed Spotify track id; confirming another import that picks a
      different video for the same id overwrites it
- [x] Confirm on a `searching` import → 409 `spotify_import_not_ready`; a second confirm → 409 `spotify_import_done`;
      no selection at all → 400 `nothing_selected` and no playlist/job created; another user's import → 404
- [x] Events: `job`, `track` per created/reset track, `spotify_import`; the worker is woken
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not add a job type or change `ck_import_jobs_type` (task 052).
- Do not change `importer.py` or `worker.py`; write local helpers in `spotify_import.py` instead of importing private
  `_`-functions from `importer.py`.

## Report

(written by the implementer)

- `backend/src/betterspotify/spotify_import.py`: added `confirm_spotify_import` (validation, new private playlist, playlist job with selected rows in position order, track reuse/reset/creation with Spotify metadata, playlist entries, job/item refresh, FTS reindex, match upsert, import status/job/playlist links) plus local helpers.
- `backend/src/betterspotify/api/spotify_imports.py`: added `POST /api/spotify-imports/{import_id}/confirm` returning `JobDetailOut` (201), publishing `job`, `track` events for created/reset tracks and `spotify_import`, and waking the worker.
- `backend/tests/test_spotify_confirm.py`: new tests for confirm results, Spotify metadata and FTS, worker completion retaining Spotify title, duplicate picks, remembered match upsert/overwrite, error cases and permissions, events and worker wake.

Check commands:
- `scripts/check.sh`: green, backend 522 passed (1 deselected), frontend 278 passed, build green.

Acceptance criteria:
- [x] An import in `review` with 4 rows: row 0 selects a new video, row 1 a video that is a `ready` library track, row 2 nothing, row 3 a video of a `failed` library track → 201; job `type: "playlist"`, `url` = the import's url, `title` = import name, items at positions 0–2 with statuses `queued`, `reused`, `queued`; a new private playlist named like the import with `source_spotify_playlist_id` set, entries in that order (3 tracks); the import is `imported` with `job_id` and `playlist_id` — met in `test_confirm_creates_playlist_job_and_items`.
- [x] The new track has title, artist, album and year from the Spotify row, `needs_metadata` false, `source_title` / `source_channel` from the candidate; it is findable by title through FTS search — met in `test_confirm_new_track_takes_spotify_metadata_and_is_searchable`.
- [x] After `worker.run_until_idle()` (fake downloader) the job is `done` and the new track keeps its Spotify title (the full-info metadata heuristic did not overwrite it) — met in `test_confirm_worker_completes_job_and_keeps_spotify_title`.
- [x] Two rows selecting the same video → items `queued` and `reused`, the playlist contains the track once — met in `test_confirm_same_video_twice_is_reused_and_added_once`.
- [x] `spotify_track_matches` holds one row per confirmed Spotify track id; confirming another import that picks a different video for the same id overwrites it — met in `test_confirm_remembers_matches_and_later_pick_overwrites`.
- [x] Confirm on a `searching` import → 409 `spotify_import_not_ready`; a second confirm → 409 `spotify_import_done`; no selection at all → 400 `nothing_selected` and no playlist/job created; another user's import → 404 — met in `test_confirm_state_and_selection_errors` and `test_confirm_other_users_import_is_not_found`.
- [x] Events: `job`, `track` per created/reset track, `spotify_import`; the worker is woken — met in `test_confirm_publishes_events_and_wakes_worker`.
- [x] `scripts/check.sh` green — met.

Deviations from the task and open questions: none.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 522 passed (1 deselected), frontend 278 passed, build green

No findings. All acceptance criteria are met and covered by meaningful tests; the implementation follows SPEC §3.6, appendix A/B/C and the task's check order.
