# 087 Typo-tolerant search

Status: open
Depends on: –
Milestone: M6

## Goal

Search tolerates small typos: a misspelled query still finds the intended tracks/artists/albums/playlists, while exact
and prefix (BM25) matches keep ranking first.

## Background

`catalog.search_track_ids` uses FTS5 prefix match (`"word"*`), artists/albums use `LIKE "%normalized%"`, playlists
`ilike`. Typos produce zero matches. Add a bounded fuzzy fallback that runs only when a group returns fewer than
`limit` results, and only for queries of ≥ 3 characters.

Decision:

- Add `catalog.levenshtein(a: str, b: str) -> int` (pure Python, no dependency) and
  `catalog.fuzzy_distance(a: str, b: str) -> int` = Levenshtein on `normalize_name` values.
- `catalog.search_track_ids_fuzzy(db, text, limit) -> list[int]`: scan tracks (title, artist, album) and return ids
  whose best `fuzzy_distance` to the query is ≤ `max(1, len(query) // 5)` (one typo up to 9 chars, two from 10), ordered
  by distance then `added_at` desc, excluding ids already found.
- `api/search.py`: for tracks/artists/albums/playlists, when the primary result has < `limit` entries, append fuzzy
  matches (tracks via `search_track_ids_fuzzy`; artists/albums/playlists via the same distance on their
  name/title), deduplicated and after the primary results.

## Files

- `backend/src/betterspotify/catalog.py`: `levenshtein`, `fuzzy_distance`, `search_track_ids_fuzzy`.
- `backend/src/betterspotify/api/search.py`: fuzzy fallback per group.
- Tests: `backend/tests/test_catalog.py`, `backend/tests/test_search_api.py`.

## Acceptance criteria

- [ ] `levenshtein("kitten", "sitting") == 3`.
- [ ] Searching a query with one typo (e.g. `Radoihead`) finds a track titled `Radiohead` via the fallback; exact/prefix
      matches are returned first and there are no duplicates.
- [ ] Queries shorter than 3 characters do not run the fuzzy fallback.
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No new dependencies; no change to the FTS index schema.
- No fuzzy matching for YouTube-link detection.

## Report

(written by the implementer)

## Review

(written by the reviewer)
