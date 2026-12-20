# 043 Home API

Status: open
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

- [ ] Track played 3 times, last 40 days ago → in `rediscover`; played 3 times, last 10 days ago → not; played 2 times,
      40 days ago, not liked → not; liked 40 days ago, never played → in; liked 5 days ago, never played → not
- [ ] Another user's plays do not count
- [ ] `rediscover` order is equal for two calls on the same day and (with enough tracks) differs on another day
- [ ] `recently_played` lists a track played twice only once, at the position of its latest play
- [ ] `recently_added` excludes `pending` tracks
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No caching of the rows.

## Report

(written by the implementer)

## Review

(written by the reviewer)
