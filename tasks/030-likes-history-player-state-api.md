# 030 Likes, play history and player state API

Status: done
Depends on: 014
Milestone: M2

## Goal

Users can like tracks, the client can record plays and read the history, and the player state (queue, position, modes)
is stored per user with "newest wins".

## Background

- SPEC §4 (play counting), §5 (remember playback state), decision 17; appendix B "Likes, history, player state".
- Likes: `PUT` inserts if missing, `DELETE` removes if present, both 204; unknown track → 404 `track_not_found`.
  `GET /api/likes` → tracks by like time desc (`track_outs`, `liked` true).
- History: `POST {track_id, played_ms}` → 404 for an unknown track; `played_ms < min(30000, (duration_s or 0) * 500)` →
  400 `play_too_short` (a track without duration needs 30 s); insert `PlayHistory(played_at=utcnow())`, 204.
  `GET /api/history?limit=` (1–200, default 50) → `[{track, played_at}]` newest first.
- Player state: body `{state: PlayerState, updated_at: datetime}` validated with a Pydantic model mirroring appendix B
  (`queue` max 1000 ints, `original_queue` same or null, `index` ≥ −1, `position_ms` ≥ 0, `context.type` one of the
  allowed values or null, `repeat` in off/all/one, `volume` 0..1); request body larger than 256 KB → 413 `too_large`
  (check `content-length`). The client `updated_at` may carry a timezone: convert to naive UTC. Store only if there is no
  row or `updated_at >= stored.updated_at`; always answer with what is stored. `GET` → `{state: null, updated_at: null}`
  without a row.

## Files

- `backend/src/betterspotify/api/likes.py`, `backend/src/betterspotify/api/history.py`,
  `backend/src/betterspotify/api/player_state.py` (new)
- `backend/tests/test_likes_history_state.py` (new)

## Acceptance criteria

- [x] PUT like twice → one row, 204 both times; DELETE twice → 204 both times; `GET /api/tracks/{id}` shows `liked`
- [x] `GET /api/likes` order is newest like first; another user's likes are not included
- [x] History: 200 s track with `played_ms: 29999` → 400 `play_too_short`; `30000` → 204; 40 s track with `played_ms:
      20000` → 204 (50 %); unknown track → 404
- [x] `GET /api/history?limit=2` → the 2 newest of 3 plays
- [x] Player state: PUT with `updated_at` T1 stores it; PUT with T0 < T1 → answer still contains the T1 state; PUT with T2
      > T1 replaces it; `updated_at` `"2026-12-20T10:00:00+01:00"` is stored as 09:00 UTC
- [x] Invalid state (`repeat: "sometimes"`, `volume: 2`, queue of 1001 ids) → 422
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not validate that queued track ids exist (deleted tracks are dropped by the client).
- No play counters on the track row; counts come from `play_history`.

## Report

(written by the implementer)

**Changed files**

- `backend/src/betterspotify/api/likes.py` (new): `PUT`/`DELETE /api/likes/{track_id}` (idempotent, 404 `track_not_found`),
  `GET /api/likes` newest like first with the user's `liked` flags.
- `backend/src/betterspotify/api/history.py` (new): `POST /api/history` with the play threshold, `GET /api/history?limit=`
  (1–200, default 50) newest first as `[{track, played_at}]`.
- `backend/src/betterspotify/api/player_state.py` (new): Pydantic models mirroring appendix B (`queue`/`original_queue`
  max 1000, `index >= -1`, `position_ms >= 0`, `volume` 0..1, `repeat` off/all/one, context type enum), `content-length`
  check → 413 `too_large` above 256 KB, timezone-aware `updated_at` normalized to naive UTC, newest-wins storage,
  `{state, updated_at}` envelope (nulls without a row).
- `backend/tests/test_likes_history_state.py` (new): 14 tests covering every acceptance criterion plus per-user
  isolation, 413, and the stored JSON row.

**Check commands**

- `scripts/check.sh`: green — backend 307 passed (1 network deselected), mypy clean, ruff format/check clean,
  frontend typecheck clean, frontend 77 passed (16 files), frontend build OK.

**Acceptance criteria**: all met, see the checked boxes above; each has a dedicated test in
`test_likes_history_state.py`.

**Deviations / open questions**

- The task's threshold formula `min(30000, (duration_s or 0) * 500)` contradicts its own parenthetical "a track
  without duration needs 30 s" (`or 0` would give a threshold of 0, so nothing would ever be rejected). Implemented
  as: duration known → `min(30000, duration_s * 500)`; duration unknown → 30000. The acceptance criteria do not
  cover the unknown-duration case; `test_history_without_duration_needs_30s` pins the chosen behaviour.
- The 413 check reads `content-length` inside the handler (FastAPI parses the JSON body before the handler runs), so
  an oversized body is rejected with 413 only when the state itself validates; a chunked request without
  `content-length` is not rejected. Matches the task's "check `content-length`" instruction.
- Re-liking keeps the original `created_at` ("inserts if missing"), so "newest like first" is by first like time.

**Rework 1** (2026-12-20)

Changed files: `backend/src/betterspotify/api/history.py` (bounded `HistoryIn` ints via `Field` guards → 422
`validation_error` instead of 500), `backend/src/betterspotify/api/player_state.py` (the 413 check moved into a
`_BodyLimitRoute` `route_class` so it runs before body parsing/validation; handler check removed),
`backend/tests/test_likes_history_state.py` (two new tests: oversized history values → 422; oversized body with an
invalid state → 413). Check commands: `scripts/check.sh` green — backend tests pass, mypy/ruff clean, frontend
typecheck/tests/build OK. Status: in review.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 316 passed (1 network deselected), mypy/ruff clean, frontend 77 passed (16 files), build green
- [x] `backend/src/betterspotify/api/history.py:24` `HistoryIn` (`track_id`, `played_ms`): unbounded ints overflow SQLite's signed 64-bit Integer bindings and return 500. Verified: `POST /api/history {"track_id": 9223372036854775808, "played_ms": 30000}` → 500, and `{"track_id": <existing>, "played_ms": 9223372036854775808}` → 500. Expected: 422 `validation_error` (like the `Path(..., ge=0, le=MAX_ID)` guards in `tracks.py`/`likes.py`), not 500. Fix: `track_id: int = Field(ge=0, le=MAX_ID)`, `played_ms: int = Field(le=MAX_ID)` (keep negatives passing validation so they still get 400 `play_too_short`), and add tests for both oversized values.
      Fixed: added `Field(ge=0, le=MAX_ID)` on `track_id` and `Field(le=MAX_ID)` on `played_ms`; new test `test_history_oversized_values_are_422`.
- [x] `backend/src/betterspotify/api/player_state.py:94` `put_player_state` / `_reject_oversized_body`: the `content-length` check runs inside the handler after FastAPI has already parsed and validated the body, so an oversized body with an invalid state returns 422 instead of 413. Verified: `PUT /api/player-state` with 256 KB padding and `"repeat": "sometimes"` → 422 `validation_error`. Task requires any request body larger than 256 KB to return 413 `too_large` (check `content-length`). Fix: check `content-length` before body parsing/validation, e.g. a small `APIRoute` subclass passed as `route_class` to this module's `APIRouter` (wrapping `get_route_handler`) that raises `AppError(413, "too_large", ...)` before delegating, and remove the handler check. Add a test with an oversized body plus an invalid state (`repeat: "sometimes"`) expecting 413 `too_large`.
      Fixed: `_BodyLimitRoute(APIRoute)` as `route_class` wraps `get_route_handler` and raises 413 before body
      parsing; handler check removed; new test `test_player_state_oversized_invalid_body_is_413_not_422`.

### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 318 passed (1 network deselected), mypy/ruff clean, frontend 77 passed (16 files), build green
- Both round-1 findings verified fixed: `HistoryIn` now bounds `track_id` (`ge=0, le=MAX_ID`) and `played_ms` (`le=MAX_ID`) with `test_history_oversized_values_are_422`; `_BodyLimitRoute` rejects `content-length > 256 KB` before body parsing via `route_class` with `test_player_state_oversized_invalid_body_is_413_not_422`.
- No findings. All acceptance criteria met and covered by tests.
