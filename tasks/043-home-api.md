# 043 Home API

Status: in review
Depends on: 042, 030
Milestone: M3

## Goal

`GET /api/home` returns the four rows of the home page: recently played, recently added, your playlists and "Haven't heard
in a while".

## Background

- SPEC §6.2 "Home" and the "Haven't heard in a while" rule; decision 11.
- `recently_played`: the user's history, distinct tracks by their latest play, newest first, 20, only existing tracks
  (any status).
- `recently_added`: `ready` tracks of all users by `added_at` desc, 20.
- `playlists`: library playlists (own + followed) by `updated_at` desc, 10, via `playlist_outs`.
- `rediscover`: ready tracks where (user's play count ≥ 3 **or** liked by the user) **and** the user's last play is more
  than 30 days ago (or never played and liked more than 30 days ago). Up to 20, order:
  `random.Random(f"{user.id}-{today.isoformat()}").shuffle(candidates)` after sorting candidates by id, so the order is
  stable for one UTC day. `now` injectable for tests.

## Files

- `backend/src/betterspotify/home.py` (new): `home_rows(db: Session, user: User, now: datetime) -> HomeOut` and the
  `HomeOut` model
- `backend/src/betterspotify/api/home.py` (new): `GET /api/home`
- `backend/tests/test_home.py` (new)

## Acceptance criteria

- [x] Track played 3 times, last 40 days ago → in `rediscover`; played 3 times, last 10 days ago → not; played 2 times,
      40 days ago, not liked → not; liked 40 days ago, never played → in; liked 5 days ago, never played → not
- [x] Another user's plays do not count
- [x] `rediscover` order is equal for two calls on the same day and (with enough tracks) differs on another day
- [x] `recently_played` lists a track played twice only once, at the position of its latest play
- [x] `recently_added` excludes `pending` tracks
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No caching of the rows.

## Report

(written by the implementer)

### Changed files

- `backend/src/betterspotify/home.py` (new): `HomeOut` and `home_rows(db, user, now)`; the four rows are built by
  `_recently_played` (grouped history, distinct tracks at their latest play, newest first, 20), `_recently_added`
  (ready tracks of all users by `added_at` desc, 20), `_library_playlists` (own + followed by `updated_at` desc, 10,
  via `playlist_outs`) and `_rediscover` (one query with outer-joined play counts and likes, 30-day cutoff, candidates
  sorted by id then `random.Random(f"{user.id}-{date}").shuffle`, up to 20; `now` injectable).
- `backend/src/betterspotify/api/home.py` (new): `GET /api/home` (auth) returning `home_rows(db, user, utcnow())`;
  included automatically by `main.py`.
- `backend/tests/test_home.py` (new): 9 tests covering all acceptance criteria plus auth, empty rows and endpoint
  wiring; `home_rows` is called directly with an injected `now` for the rule and ordering tests.

### Check commands

- `scripts/check.sh`: green — backend 394 passed (1 network test deselected), frontend 238 passed, ruff/mypy/tsc clean.

### Acceptance criteria

- rediscover rules: met — `test_rediscover_rules` covers all five cases (3 plays/40 d in; 3 plays/10 d out; 2 plays/40 d
  unliked out; liked 40 d never played in; liked 5 d never played out).
- other user's plays: met — `test_rediscover_ignores_other_users`: Bob's 3 plays and like 40 d ago do not put the track
  in Alice's `rediscover`, and Alice's `recently_played` stays empty.
- stable daily order: met — `test_rediscover_order_stable_within_a_day`: two calls with the same `now` give the same
  order over 30 candidates; `now + 1 day` gives a different order.
- recently_played dedup: met — `test_recently_played_dedupes_at_latest_play`: track played at day 3 and day 1 appears
  once, ahead of the track played at day 2.
- recently_added excludes pending: met — `test_recently_added_excludes_pending`.
- `scripts/check.sh` green: met.

### Deviations and open questions

- None. Note: "only existing tracks" for `recently_played` is covered by a test that a `failed`-status track stays in
  the row (any status counts); a deleted track cannot leave an orphan history row because the FK cascades
  (`PRAGMA foreign_keys=ON`), so the in-code filter is defensive only.

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-02-14)
Checks: `scripts/check.sh` green, backend 394 passed (1 network test deselected, 9 in `tests/test_home.py`), frontend 238 passed, ruff/mypy/tsc clean.
No findings: all acceptance criteria are met and covered by tests; `_rediscover` matches SPEC §6.2 / decision 11 including boundaries (strict `< cutoff`, liked-never-played branch, other users' plays ignored, seed `f"{user.id}-{date}"`), `_library_playlists` mirrors `GET /api/playlists?scope=library` with limit 10, and there are no changes outside the named files.

Status: done
