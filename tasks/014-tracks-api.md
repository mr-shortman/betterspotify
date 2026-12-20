# 014 Track list, track detail, streaming and covers

Status: done
Depends on: 012
Milestone: M1

## Goal

The library can be listed, searched, sorted and paged, single tracks read, ready tracks streamed with HTTP range support,
and covers fetched, all behind login.

## Background

- SPEC §5 (streaming, cache headers) and appendix B "Shared objects" (`Track`), "Tracks and covers".
- `Track.liked` needs the current user's likes: load the liked ids of the listed tracks with one query.
  `can_delete` = admin or `track.added_by == user.id`.
- List: `query` → `catalog.search_track_ids(db, query, limit=1000)` as an id filter (keep the normal sort; with `query`
  and no explicit `sort`, order by search rank). Sorting: `title` → `Track.title` case-insensitive; `artist` →
  artist name then title; `album` → album title (NULLs last) then title; `duration` → `duration_s` (NULLs last);
  `added_at`. Always `Track.id` as the last tie-breaker so paging is stable. Default order: `desc` for `added_at`, else
  `asc`.
- Cursor: `base64.urlsafe_b64encode(str(offset))`; a broken cursor → 400 `bad_request`. `next_cursor` is null on the last
  page.
- `ids=1,5,3`: return those tracks that exist, in that order, all other parameters ignored, `next_cursor` null; more than
  1000 ids or a non-integer → 422 `validation_error`.
- Stream: Starlette's `FileResponse` supports `Range` already. `media_type="audio/mp4"`, header
  `Cache-Control: private, max-age=31536000, immutable`. Track not `ready` → 409 `track_not_ready`; ready but file
  missing on disk → 404 `track_not_found` and an error log line.
- Covers: `youtube_id` must match `^[A-Za-z0-9_-]{11}$`, else 404 `cover_not_found` (prevents path tricks); `size` in
  {120, 600}, else 422; `Cache-Control: private, max-age=86400`.

## Files

- `backend/src/betterspotify/schemas.py`: `ArtistRefOut(id, name)`, `AlbumRefOut(id, title)`, `TrackOut` (appendix B
  `Track`), `track_outs(db: Session, tracks: Sequence[Track], user: User) -> list[TrackOut]`,
  `track_out(db, track, user) -> TrackOut`
- `backend/src/betterspotify/api/tracks.py` (new): `GET /api/tracks`, `GET /api/tracks/{id}`,
  `GET /api/tracks/{id}/stream`; response `{items, next_cursor}` as model `TrackPage`
- `backend/src/betterspotify/api/covers.py` (new): `GET /api/covers/{youtube_id}`
- `backend/tests/helpers.py`: add `create_track(db, settings, youtube_id: str, title: str = "Song", artist: str = "Artist",
  album: str | None = None, status: str = "ready", added_by: int | None = None, with_file: bool = True,
  added_at: datetime | None = None) -> Track` (uses `catalog`, writes a tone with `media_helpers.make_tone` to the audio
  path and covers with `make_image` + `media.make_covers` when `with_file`, sets `has_cover`, reindexes, commits)
- `backend/tests/test_tracks_api.py` (new)

## Acceptance criteria

- [x] Default list: newest first; `sort=title` A→Z case-insensitive; `sort=artist&order=desc`; ties broken by id
- [x] `limit=2` over 5 tracks: pages of 2, 2, 1; the last has `next_cursor: null`; the union is all 5 without duplicates
- [x] `added_by=me` returns only own imports; `status=ready` hides a `pending` track; default includes it
- [x] `artist_id` / `album_id` filters work; `query=hal` finds "Halo" and not "Hello"
- [x] `ids=3,1,999` → tracks 3 and 1 in that order
- [x] `liked` is true for a track the user liked (insert a `likes` row directly) and false for another user;
      `can_delete` true for importer and admin, false for others
- [x] Stream of a ready track: 200 with `content-type: audio/mp4`, `accept-ranges: bytes`, the cache header; with
      `Range: bytes=0-99` → 206, body length 100, `content-range: bytes 0-99/<size>`
- [x] Stream of a pending track → 409 `track_not_ready`; unknown id → 404 `track_not_found`
- [x] Cover 120 and 600 → `image/jpeg`; missing → 404 `cover_not_found`; `/api/covers/..%2F..%2Fx` or an id of wrong length
      → 404; `size=300` → 422
- [x] Every endpoint without login → 401
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No own Range parsing (FileResponse does it).
- No N+1 queries for likes in lists.
- No PATCH/DELETE yet (task 023).

## Report

**Changed files**

- `backend/src/betterspotify/schemas.py`: added `ArtistRefOut`, `AlbumRefOut` and `TrackOut` (appendix B `Track`) plus
  `track_outs`/`track_out` — liked ids of a list are loaded with one query (no N+1), `can_delete` is admin or importer.
- `backend/src/betterspotify/api/tracks.py` (new): `GET /api/tracks` (filters, FTS `query`, five sorts with `Track.id`
  tie-breaker, base64 offset cursor, `ids` mode), `GET /api/tracks/{id}` and `GET /api/tracks/{id}/stream`
  (Starlette `FileResponse` for `Range`, `audio/mp4`, immutable cache header, 409/404 rules, error log for a missing file).
- `backend/src/betterspotify/api/covers.py` (new): `GET /api/covers/{youtube_id}` — 11-char id check against path tricks,
  `size` in {120, 600} (default 600), `image/jpeg`, `Cache-Control: private, max-age=86400`.
- `backend/tests/helpers.py`: added `create_track` (catalog entries, tone + both cover files when `with_file`,
  `has_cover`, reindex, commit).
- `backend/tests/test_tracks_api.py` (new): 29 tests covering every acceptance criterion plus cursor format,
  broken cursor, limit bounds, track detail and missing-file stream.
- `tasks/014-tracks-api.md`: status and this report.

**Check commands**

- `scripts/check.sh`: green — backend ruff format/check clean, mypy clean, 249 passed (1 network deselected);
  frontend typecheck, 5 passed, build green.

**Acceptance criteria** (all met)

- [x] Default list newest first; `sort=title` case-insensitive A→Z; `sort=artist&order=desc`; ties by id —
      `test_default_list_is_newest_first`, `test_sort_title_is_case_insensitive`, `test_sort_artist_desc`,
      `test_ties_are_broken_by_id`.
- [x] `limit=2` over 5 tracks → pages 2, 2, 1, last `next_cursor: null`, union all 5 without duplicates —
      `test_limit_pages_through_all_tracks`; cursor is base64 of the offset (`test_cursor_is_base64_of_the_offset`),
      broken cursor → 400 `bad_request` (`test_broken_cursor_is_rejected`).
- [x] `added_by=me`; `status=ready` hides a `pending` track, default includes it — `test_added_by_me`,
      `test_status_ready_hides_pending`.
- [x] `artist_id`/`album_id` filters; `query=hal` finds "Halo" not "Hello" — `test_artist_and_album_filters`,
      `test_query_finds_prefix_matches`.
- [x] `ids=3,1,999` → tracks 3 and 1 in that order — `test_ids_returns_existing_tracks_in_order`;
      non-integer and >1000 ids → 422 `validation_error` (`test_ids_validation`).
- [x] `liked` per user (direct `likes` row), false for another user; `can_delete` for importer and admin, false
      for others — `test_liked_flag_per_user`, `test_can_delete_for_importer_and_admin`.
- [x] Stream ready: 200, `audio/mp4`, `accept-ranges: bytes`, cache header; `Range: bytes=0-99` → 206, 100 bytes,
      `content-range: bytes 0-99/<size>` — `test_stream_ready_track`, `test_stream_range_request`.
- [x] Stream pending → 409 `track_not_ready`; unknown id → 404 `track_not_found` — `test_stream_pending_track`,
      `test_stream_unknown_track`; ready but file gone → 404 + error log (`test_stream_missing_file`).
- [x] Covers 120/600 → `image/jpeg`; missing → 404 `cover_not_found`; `..%2F..%2Fx` and wrong-length ids → 404;
      `size=300` → 422 — `test_cover_sizes`, `test_cover_missing`, `test_cover_rejects_path_tricks_and_wrong_lengths`,
      `test_cover_invalid_size`.
- [x] Every endpoint without login → 401 — `test_endpoints_require_login`.
- [x] `scripts/check.sh` green.

**Deviations and open questions**

- Search-rank order: with `query` and no explicit `sort`, the FTS rank (best first) is the order and the `order`
  parameter does not apply there (rank is inherently best-first). With an explicit `sort`, the normal sort applies and
  the FTS ids act as a filter, as the task describes.
- Cover `size` is validated with an explicit check (422 `validation_error`) because a `Literal[120, 600]` query
  parameter does not coerce the string value in this FastAPI version.
- The `Track.id` tie-breaker follows the sort direction (e.g. `added_at desc` → `id desc`).
- `query=` (empty) returns an empty page (`search_track_ids` finds no words); `ids=` (empty) → 422 (non-integer).
- Rank mode pages in Python over the ≤1000 FTS-filtered tracks (bounded by the search cap); the sorted modes page in SQL.
- Extra tests beyond the criteria: album/duration NULLs-last sorts, cursor format, broken cursor, limit bounds (422),
  track detail, missing-file stream, `ids` validation.

**Rework 1**

- `backend/src/betterspotify/api/tracks.py`: `sort=album`/`sort=duration` now apply `order=desc` to the primary key
  (`nulls_last(Album.title.desc())` / `nulls_last(Track.duration_s.desc())`, NULLs stay last); `_decode_cursor` rejects
  offsets outside `0..2**63-1` (400 `bad_request`) instead of overflowing SQLite's INTEGER.
- `backend/tests/test_tracks_api.py`: added `test_sort_album_desc_puts_nulls_last`, `test_sort_duration_desc_puts_nulls_last`
  and `test_cursor_out_of_range_is_rejected`.
- `scripts/check.sh`: green — backend ruff clean, mypy clean, 252 passed (1 network deselected); frontend typecheck,
  5 passed, build green.

**Rework 2**

- `backend/src/betterspotify/api/tracks.py`: integer ids are constrained to SQLite's signed 64-bit range —
  `artist_id`/`album_id` use `Query(ge=0, le=MAX_ID)`, `{track_id}` in `get_track` and `stream_track` uses
  `Path(ge=0, le=MAX_ID)` (FastAPI validation errors already map to 422 `validation_error`), and `_list_by_ids`
  rejects any parsed `ids` value outside `0..2**63-1` with 422 `validation_error`; no more `OverflowError` 500s.
- `backend/tests/test_tracks_api.py`: added `test_out_of_range_integers_are_rejected` asserting 422
  `validation_error` for `ids`, `artist_id`, `album_id`, `{track_id}` and `{track_id}/stream` with
  `999999999999999999999999999999`.
- `scripts/check.sh`: green — backend ruff clean, mypy clean, 253 passed (1 network deselected); frontend typecheck,
  5 passed, build green.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 249 passed (1 network deselected), frontend 5 passed, build OK

- [x] `backend/src/betterspotify/api/tracks.py:126` (`list_tracks`, `sort=album` and `sort=duration`): `order=desc` is ignored for these two sorts — `nulls_last(Album.title)` and `nulls_last(Track.duration_s)` always sort ascending. Expected: `GET /api/tracks?sort=album&order=desc` with albums "Alpha Hits", "Zebra Hits", and `null` returns `["Zebra Hits", "Alpha Hits", None]`; `GET /api/tracks?sort=duration&order=desc` with durations `100`, `200`, `null` returns `[200, 100, None]` (NULLs stay last). Apply the direction to the primary key too (e.g. `nulls_last(desc(Album.title))` / `nulls_last(desc(Track.duration_s))` when descending) and add tests for both `order=desc` cases. — Fixed: the sort direction is now applied to the primary key (`nulls_last(Album.title.desc())` / `nulls_last(Track.duration_s.desc())` when descending, NULLs stay last), covered by `test_sort_album_desc_puts_nulls_last` and `test_sort_duration_desc_puts_nulls_last`.
- [x] `backend/src/betterspotify/api/tracks.py:48` (`_decode_cursor`): a cursor that decodes to a positive integer larger than SQLite's signed 64-bit offset (e.g. base64url of `999999999999999999999999999999`) passes validation and then raises `OverflowError: Python int too large to convert to SQLite INTEGER` in `statement.offset(...)` on line 135, returning 500. Expected: 400 `bad_request`. Reject offsets outside `0..2**63-1` in `_decode_cursor` and add a test case. — Fixed: `_decode_cursor` now rejects offsets outside `0..2**63-1` with 400 `bad_request`, covered by `test_cursor_out_of_range_is_rejected`.

### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 252 passed (1 network deselected), frontend 5 passed, build OK

- [x] `backend/src/betterspotify/api/tracks.py:73-74,95-98,149-152,159-160,174` (`list_tracks` filters and `ids`, `get_track`, `stream_track`): integers outside SQLite's signed 64-bit range reach SQLite bindings and raise `OverflowError`, returning 500. Confirmed with `GET /api/tracks?ids=999999999999999999999999999999` and `GET /api/tracks/999999999999999999999999999999` (and `/stream`); `artist_id`/`album_id` with the same value have the same problem. Expected: constrain integer ids to `0..2**63-1` and return `422 validation_error` for out-of-range values: use `Query(ge=0, le=2**63 - 1)` for `artist_id`/`album_id`, `Path(ge=0, le=2**63 - 1)` for `{track_id}` in both routes, and reject any parsed `ids` value outside `0..2**63-1` with `AppError(422, "validation_error", ...)`. Add tests for `ids`, `artist_id`, `album_id` and `{track_id}`/`{track_id}/stream` with `999999999999999999999999999999` asserting 422 `validation_error`. — Fixed: `artist_id`/`album_id` use `Query(ge=0, le=MAX_ID)` and `{track_id}` in both routes `Path(ge=0, le=MAX_ID)` (FastAPI validation errors map to 422 `validation_error`), `_list_by_ids` rejects any parsed id outside `0..2**63-1`, covered by `test_out_of_range_integers_are_rejected` for all five parameters.

### Round 3 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 253 passed (1 network deselected), frontend 5 passed, build OK

- No findings. Round 1 and Round 2 findings are verified fixed and all acceptance criteria are met.
