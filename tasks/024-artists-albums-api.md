# 024 Artists and albums API: list, detail, rename, merge

Status: done
Depends on: 023
Milestone: M2

## Goal

Artists and albums can be listed and viewed with their tracks and total duration; any user can rename an artist and
merge one artist into another.

## Background

- SPEC §4 (merging rules), appendix B "Artists, albums, search", decisions 18 and 19.
- Lists contain only artists/albums with at least one track (any status). `track_count` counts all tracks;
  `duration_s` sums `duration_s` of `ready` tracks. Album `cover_youtube_id`: first `ready` track with `has_cover` by
  `added_at`. Track lists inside details: `added_at` ascending, serialized with `track_outs`.
- Artist detail `albums`: albums of that artist, by year (NULLs last) then title.
- Rename (`PATCH /api/artists/{id}` `{name}`, stripped, 1–200): new normalized name equal to another artist's →
  409 `AppError(409, "artist_exists", ..., extra={"other_id": other.id})`; equal to its own (case/diacritics change) →
  just update `name`; else update `name` and `name_normalized`. Reindex all its tracks.
- Merge (`POST /api/artists/{id}/merge` `{into_id}`): `into_id == id` → 400 `merge_into_self`; unknown ids → 404
  `artist_not_found`. `catalog.merge_artists(db, source, target)`: for each source album: if the target has an album with
  the same `title_normalized` → move the album's tracks there (keep the target album's year, or take the source year if
  the target's is NULL) and delete the source album; else set `album.artist_id = target.id`. Then all source tracks →
  target, delete the source artist, reindex all moved tracks. Returns the target `Artist`. Publish one `track` event per
  moved track.

## Files

- `backend/src/betterspotify/schemas.py`: `ArtistOut(id, name, track_count)`, `AlbumOut(id, title, year, artist:
  ArtistRefOut, track_count, cover_youtube_id)`, `ArtistDetailOut(ArtistOut + albums, tracks, duration_s)`,
  `AlbumDetailOut(AlbumOut + tracks, duration_s)`; helpers `artist_outs(db, artists) -> list[ArtistOut]`,
  `album_outs(db, albums) -> list[AlbumOut]` (aggregate counts and covers with grouped queries, no N+1)
- `backend/src/betterspotify/catalog.py`: `merge_artists(db: Session, source: Artist, target: Artist) -> list[int]`
  (returns moved track ids)
- `backend/src/betterspotify/api/artists.py` (new): `GET /api/artists?sort=name|track_count`, `GET /api/artists/{id}`,
  `PATCH /api/artists/{id}`, `POST /api/artists/{id}/merge`
- `backend/src/betterspotify/api/albums.py` (new): `GET /api/albums?sort=title|year|artist`, `GET /api/albums/{id}`
- `backend/tests/test_artists_albums.py` (new)

## Acceptance criteria

- [x] `GET /api/artists` lists two artists with correct `track_count`, by name case-insensitive; `sort=track_count`
      orders by count descending, then name
- [x] Artist detail: tracks by `added_at` ascending, `duration_s` = sum of ready tracks only, albums listed
- [x] Album with a cover-less first track and a second track with cover → `cover_youtube_id` of the second
- [x] Rename "beyonce" → "Beyoncé" (same normalized name) → 200, name changed; rename to the name of another artist →
      409 `artist_exists` with `other_id`
- [x] Merge "The Beatles" (album "Abbey Road", 2 tracks; album "Help!", 1 track) into "Beatles" (album "abbey road", 1
      track) → target has 4 tracks, albums "abbey road" (3 tracks) and "Help!"; the source artist and its "Abbey Road"
      album are gone; FTS finds the moved tracks under the target name
- [x] Merge into itself → 400 `merge_into_self`; unknown target → 404 `artist_not_found`
- [x] `GET /api/albums?sort=year` and album detail work; unknown album → 404 `album_not_found`
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No album rename/merge endpoints (not in the spec; album edits happen through track PATCH).
- No artist images.

## Report

- Changed files:
  - `backend/src/betterspotify/schemas.py`: `ArtistOut`, `AlbumOut`, artist/album detail models and grouped `artist_outs`/`album_outs` helpers.
  - `backend/src/betterspotify/catalog.py`: `merge_artists` with album merging, track moves, source deletion and FTS reindexing.
  - `backend/src/betterspotify/api/artists.py`: artist list/detail/rename/merge endpoints and track events on merge.
  - `backend/src/betterspotify/api/albums.py`: album list/detail endpoints with sorting.
  - `backend/tests/test_artists_albums.py`: coverage for sorting, details, covers, rename conflicts, merge and events.
- Checks: `scripts/check.sh`: green (backend all passed, frontend 77 passed, build green).
- Acceptance criteria:
  - [x] `GET /api/artists` lists two artists with correct `track_count`, by name case-insensitive; `sort=track_count` orders by count descending, then name
  - [x] Artist detail: tracks by `added_at` ascending, `duration_s` = sum of ready tracks only, albums listed
  - [x] Album with a cover-less first track and a second track with cover → `cover_youtube_id` of the second
  - [x] Rename "beyonce" → "Beyoncé" (same normalized name) → 200, name changed; rename to the name of another artist → 409 `artist_exists` with `other_id`
  - [x] Merge "The Beatles" (album "Abbey Road", 2 tracks; album "Help!", 1 track) into "Beatles" (album "abbey road", 1 track) → target has 4 tracks, albums "abbey road" (3 tracks) and "Help!"; the source artist and its "Abbey Road" album are gone; FTS finds the moved tracks under the target name
  - [x] Merge into itself → 400 `merge_into_self`; unknown target → 404 `artist_not_found`
  - [x] `GET /api/albums?sort=year` and album detail work; unknown album → 404 `album_not_found`
  - [x] `scripts/check.sh` green
- Deviations: `catalog.merge_artists` returns moved track ids per the Files signature (the Background sentence says target `Artist`; the ids are needed to publish per-track events).
- Rework 1: strengthened the merge FTS test to assert the old source artist name no longer matches moved tracks.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 268 passed (1 deselected), frontend 77 passed, build green
- [x] `backend/tests/test_artists_albums.py:247` `test_merge_artists_moves_albums_tracks_events_and_reindexes`: the FTS assertion does not prove that the moved tracks were reindexed under the target name. `catalog.search_track_ids(db, "Beatles", 10)` would also match tracks still indexed under the source name "The Beatles", so the test passes even if `reindex_tracks` is not called in `merge_artists`. Expected: add an assertion that the old source name is gone, e.g. `assert not set(moved_ids) & set(catalog.search_track_ids(db, "The", 10))` (no title or album of these tracks contains "The"). (Fixed: added assertion that querying the old source name "The" no longer matches any moved track.)

### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 268 passed (1 deselected), frontend 77 passed, build green
- No findings. Round 1 finding is fixed: the merge test asserts that the old source name no longer matches the moved tracks after reindexing.
