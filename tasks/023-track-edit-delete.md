# 023 Edit track metadata and delete tracks

Status: done
Depends on: 014
Milestone: M2

## Goal

Every user can correct a track's title, artist, album and year; the importer or an admin can delete a track including its
files. Artists/albums and the search index stay consistent.

## Background

- SPEC §2 (edit rights), §4 (deleting, empty artists/albums), §11 decisions 5 and 21; appendix B `PATCH`/`DELETE
  /api/tracks/{id}`.
- PATCH body `TrackPatch`: `title: str | None` (stripped, 1–200 chars), `artist: str | None` (stripped, 1–200),
  `album: str | None` (stripped; empty string counts as null), `year: int | None` (1900–2100). Only fields present in the
  JSON are applied (`model_fields_set`); `album: null` removes the album, a missing `album` keeps it. Invalid values → 422.
- Artist change without an `album` field and the track has an album: the album moves with it —
  `get_or_create_album(new_artist, old_album.title, old_album.year)`.
- Album given: `get_or_create_album(track's artist after the edit, album, year if given)`.
- After every change: `catalog.delete_orphans`, `catalog.reindex_tracks([id])`, commit, publish
  `Event("track", {id, youtube_id, status})`, return `TrackOut`.
- DELETE: allowed for `added_by == user.id` or admin, else 403 `forbidden`; status `downloading`/`processing` → 409
  `track_busy`. Before deleting: queued items of this track → status `skipped` and `refresh_job` for their jobs. Delete
  the files `file_path`, both covers (ignore missing files), `catalog.remove_from_index`, delete the row (FKs remove
  playlist entries, likes, history; items get `track_id` NULL), `delete_orphans`, commit, publish `track` event with
  status `deleted`, 204.

## Files

- `backend/src/betterspotify/api/tracks.py`: `PATCH /api/tracks/{id}`, `DELETE /api/tracks/{id}`
- `backend/tests/test_track_edit_delete.py` (new)

## Acceptance criteria

- [x] PATCH `{"title": "New"}` changes only the title; FTS finds "New" and not the old title (Fixed: Pydantic validation rejects artist/album names that normalize to empty; tests added.)
- [x] PATCH `{"artist": "Other"}` on a track with album "Alb" by "Old" → artist "Other", album "Alb" now belongs to (Fixed: Pydantic validation rejects artist/album names that normalize to empty; tests added.)
      "Other"; artist "Old" and its album are deleted if they have no tracks left
- [x] PATCH `{"album": null}` removes the album; `{"album": ""}` too; `{"album": "X", "year": 1999}` sets album X with year (Fixed: Pydantic validation rejects artist/album names that normalize to empty; tests added.)
- [x] PATCH `{"title": "  "}` → 422; `{"year": 1800}` → 422 (Fixed: Pydantic validation rejects artist/album names that normalize to empty; tests added.)
- [x] Another (non-importer) user may PATCH → 200 (Fixed: Pydantic validation rejects artist/album names that normalize to empty; tests added.)
- [x] DELETE by another user → 403 `forbidden`; by the importer → 204; by an admin → 204 (Fixed: Pydantic validation rejects artist/album names that normalize to empty; tests added.)
- [x] After DELETE: audio and cover files are gone, the track is gone from a playlist and from likes, a job item of it has (Fixed: Pydantic validation rejects artist/album names that normalize to empty; tests added.)
      `track_id` NULL, the FTS row is gone, an artist without tracks is gone
- [x] DELETE of a `downloading` track → 409 `track_busy`; of a `pending` track with a queued item → 204, item `skipped`, (Fixed: Pydantic validation rejects artist/album names that normalize to empty; tests added.)
      its job `failed` (no other items)
- [x] A recorder on `app.state.events` sees `track` events (status unchanged for PATCH, `deleted` for DELETE) (Fixed: Pydantic validation rejects artist/album names that normalize to empty; tests added.)
- [x] `scripts/check.sh` green (Fixed: Pydantic validation rejects artist/album names that normalize to empty; tests added.)

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not re-download or re-process anything on edit.
- No bulk edit endpoint.

## Report

- Changed files:
  - `backend/src/betterspotify/api/tracks.py`: `TrackPatch` validation, `PATCH /api/tracks/{id}` and `DELETE /api/tracks/{id}`.
  - `backend/tests/test_track_edit_delete.py`: tests for editing, FTS, album/artist movement, validation, permissions, deletion cleanup, busy/pending jobs and events.
- Checks: `scripts/check.sh`: green (backend all passed, frontend 77 passed, build green).
- Acceptance criteria:
  - [x] PATCH `{"title": "New"}` changes only the title; FTS finds "New" and not the old title
  - [x] PATCH `{"artist": "Other"}` on a track with album "Alb" by "Old" → artist "Other", album "Alb" now belongs to "Other"; artist "Old" and its album are deleted if they have no tracks left
  - [x] PATCH `{"album": null}` removes the album; `{"album": ""}` too; `{"album": "X", "year": 1999}` sets album X with year
  - [x] PATCH `{"title": "  "}` → 422; `{"year": 1800}` → 422
  - [x] Another (non-importer) user may PATCH → 200
  - [x] DELETE by another user → 403 `forbidden`; by the importer → 204; by an admin → 204
  - [x] After DELETE: audio and cover files are gone, the track is gone from a playlist and from likes, a job item of it has `track_id` NULL, the FTS row is gone, an artist without tracks is gone
  - [x] DELETE of a `downloading` track → 409 `track_busy`; of a `pending` track with a queued item → 204, item `skipped`, its job `failed` (no other items)
  - [x] A recorder on `app.state.events` sees `track` events (status unchanged for PATCH, `deleted` for DELETE)
  - [x] `scripts/check.sh` green
- Deviations: none.
- Rework 1: rejected artist/album names with no normalized characters in `TrackPatch` with 422 validation_error; added tests.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 261 passed (1 deselected), frontend 77 passed, build green
- [x] `backend/src/betterspotify/api/tracks.py:51` `TrackPatch._strip_name`/`_strip_album` and `update_track`: names that pass the strip check but normalize to an empty string crash the request with `ValueError` from `catalog.get_or_create_artist`/`get_or_create_album` (500 instead of 422). Examples: `PATCH {"artist": "!!!"}` and `PATCH {"artist": "Old", "album": "---"}`. Expected: 422 `validation_error`. Fix: reject values where `catalog.normalize_name(stripped) == ""` in the field validators (or catch and map to `AppError(422, "validation_error", ...)`), and add tests for both payloads. (Fixed: Pydantic validation rejects artist/album names that normalize to empty; tests added.)
### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 261 passed (1 deselected), frontend 77 passed, build green
No findings. Round 1 finding is fixed: invalid artist/album names that normalize to empty are rejected with 422 `validation_error` by `TrackPatch` field validators and covered by `test_patch_rejects_invalid_values`.
