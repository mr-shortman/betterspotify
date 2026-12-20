# 026 Search API

Status: done
Depends on: 024, 025
Milestone: M2

## Goal

`GET /api/search?q=` returns matching tracks, artists, albums and visible playlists in one answer, or the parsed YouTube
link when the query is a YouTube URL.

## Background

- SPEC §6.2 "Search", appendix B `GET /api/search`.
- YouTube detection first: `parse_youtube_url(q)` succeeds → `{"youtube": {"kind", "video_id", "playlist_id"}, tracks: [],
  artists: [], albums: [], playlists: []}`. A `UrlError` means "normal search".
- `q` stripped; empty → all lists empty, `youtube: null`. `limit` 1–50, default 20, per group.
- Tracks: `catalog.search_track_ids(db, q, limit)` → `track_outs` in rank order (all statuses).
- Artists/albums: `normalize_name(q)` as substring of `name_normalized` / `title_normalized` (`LIKE '%' || :n || '%'`),
  only with at least one track, prefix matches first, then by name. Empty normalized query → empty lists.
- Playlists: visible ones (own of any visibility + others' shared/collaborative), `lower(name) LIKE lower('%q%')` (escape
  `%` and `_` in `q`), by `updated_at` desc, serialized with `playlist_outs`.

## Files

- `backend/src/betterspotify/api/search.py` (new): `GET /api/search`, response model `SearchOut`
- `backend/tests/test_search_api.py` (new)

## Acceptance criteria

- [x] `q=https://youtu.be/dQw4w9WgXcQ` → `youtube.kind == "video"`, other lists empty
- [x] `q=beyo` → artist "Beyoncé" and her tracks; `q=halo` → track "Halo"
- [x] Artists: for `q=be`, "Bee Gees" (prefix) comes before "Abba Beats" (substring)
- [x] Playlists: B's search finds A's shared playlist "Summer Hits" for `q=summer`, not A's private "Summer Private"
- [x] `q=100%` does not match everything (escaped)
- [x] `q=` → all empty; `limit=2` limits each group to 2
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No search on YouTube (non-goal).
- No separate endpoints per group.

## Report

Status: done

### Changed files

- `backend/src/betterspotify/api/search.py` (new): `GET /api/search` with `SearchOut` response model; YouTube link
  detection first (`parse_youtube_url`, `UrlError` falls back to normal search), FTS track search in rank order (all
  statuses), artist/album substring search on normalized names with prefix-first ordering and at-least-one-track
  filter, playlist search over visible playlists (own of any visibility + others' shared/collaborative) with escaped
  `lower(name) LIKE` and `updated_at` desc, `limit` 1–50 default 20 per group, empty query returns all-empty result.
- `backend/tests/test_search_api.py` (new): 14 tests covering every acceptance criterion plus playlist link parsing,
  non-URL fallback, artists without tracks, album search, auth requirement, invalid limit, playlist ordering.

### Check commands

- `scripts/check.sh`: green — backend 149 passed, mypy clean, ruff clean, frontend 77 passed, frontend build ok.

### Acceptance criteria

- met: all seven criteria checked above; each has a test in `test_search_api.py`.

### Deviations and open questions

- Playlist matching uses SQLAlchemy `ilike` with `escape="\\"` (equivalent to `lower(name) LIKE lower('%q%')` with
  `%`, `_` and the escape character escaped), matching the intent of the task text.
- Artists/albums are also capped by `limit` ("per group" per the task); the spec does not state a cap for these groups.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 293 passed, frontend 77 passed, 14 tests in test_search_api.py passed. No findings.
