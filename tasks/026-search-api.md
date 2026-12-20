# 026 Search API

Status: open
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

- [ ] `q=https://youtu.be/dQw4w9WgXcQ` → `youtube.kind == "video"`, other lists empty
- [ ] `q=beyo` → artist "Beyoncé" and her tracks; `q=halo` → track "Halo"
- [ ] Artists: for `q=be`, "Bee Gees" (prefix) comes before "Abba Beats" (substring)
- [ ] Playlists: B's search finds A's shared playlist "Summer Hits" for `q=summer`, not A's private "Summer Private"
- [ ] `q=100%` does not match everything (escaped)
- [ ] `q=` → all empty; `limit=2` limits each group to 2
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No search on YouTube (non-goal).
- No separate endpoints per group.

## Report

(written by the implementer)

## Review

(written by the reviewer)
