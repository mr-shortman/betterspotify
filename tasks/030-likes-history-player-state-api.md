# 030 Likes, play history and player state API

Status: open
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

- [ ] PUT like twice → one row, 204 both times; DELETE twice → 204 both times; `GET /api/tracks/{id}` shows `liked`
- [ ] `GET /api/likes` order is newest like first; another user's likes are not included
- [ ] History: 200 s track with `played_ms: 29999` → 400 `play_too_short`; `30000` → 204; 40 s track with `played_ms:
      20000` → 204 (50 %); unknown track → 404
- [ ] `GET /api/history?limit=2` → the 2 newest of 3 plays
- [ ] Player state: PUT with `updated_at` T1 stores it; PUT with T0 < T1 → answer still contains the T1 state; PUT with T2
      > T1 replaces it; `updated_at` `"2026-12-20T10:00:00+01:00"` is stored as 09:00 UTC
- [ ] Invalid state (`repeat: "sometimes"`, `volume: 2`, queue of 1001 ids) → 422
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not validate that queued track ids exist (deleted tracks are dropped by the client).
- No play counters on the track row; counts come from `play_history`.

## Report

(written by the implementer)

## Review

(written by the reviewer)
