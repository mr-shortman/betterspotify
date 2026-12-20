# 014 Track list, track detail, streaming and covers

Status: open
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

- [ ] Default list: newest first; `sort=title` A→Z case-insensitive; `sort=artist&order=desc`; ties broken by id
- [ ] `limit=2` over 5 tracks: pages of 2, 2, 1; the last has `next_cursor: null`; the union is all 5 without duplicates
- [ ] `added_by=me` returns only own imports; `status=ready` hides a `pending` track; default includes it
- [ ] `artist_id` / `album_id` filters work; `query=hal` finds "Halo" and not "Hello"
- [ ] `ids=3,1,999` → tracks 3 and 1 in that order
- [ ] `liked` is true for a track the user liked (insert a `likes` row directly) and false for another user;
      `can_delete` true for importer and admin, false for others
- [ ] Stream of a ready track: 200 with `content-type: audio/mp4`, `accept-ranges: bytes`, the cache header; with
      `Range: bytes=0-99` → 206, body length 100, `content-range: bytes 0-99/<size>`
- [ ] Stream of a pending track → 409 `track_not_ready`; unknown id → 404 `track_not_found`
- [ ] Cover 120 and 600 → `image/jpeg`; missing → 404 `cover_not_found`; `/api/covers/..%2F..%2Fx` or an id of wrong length
      → 404; `size=300` → 422
- [ ] Every endpoint without login → 401
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No own Range parsing (FileResponse does it).
- No N+1 queries for likes in lists.
- No PATCH/DELETE yet (task 023).

## Report

(written by the implementer)

## Review

(written by the reviewer)
