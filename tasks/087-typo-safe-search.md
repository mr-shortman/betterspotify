# 087 Typo-tolerant search

Status: done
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

- [x] `levenshtein("kitten", "sitting") == 3`.
- [x] Searching a query with one typo (e.g. `Radoihead`) finds a track titled `Radiohead` via the fallback; exact/prefix
      matches are returned first and there are no duplicates.
- [x] Queries shorter than 3 characters do not run the fuzzy fallback.
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No new dependencies; no change to the FTS index schema.
- No fuzzy matching for YouTube-link detection.

## Report

Changed files:

- `backend/src/betterspotify/catalog.py`: added pure-Python `levenshtein`, `fuzzy_distance`, `fuzzy_threshold` and
  `search_track_ids_fuzzy` (scans title/artist/album, distance then `added_at` desc, optional excluded ids).
- `backend/src/betterspotify/api/search.py`: appends fuzzy matches for tracks, artists, albums and playlists only when
  the primary group is under `limit`, deduplicated and after primary results.
- `backend/tests/test_catalog.py`: covers edit distance, normalization, fuzzy ordering, threshold by query length and
  exclusion.
- `backend/tests/test_search_api.py`: covers typo track lookup, primary-first ordering without duplicates, short-query
  guard, all four groups and the per-group limit.
- `tasks/087-typo-safe-search.md`: status, report and criteria.

Checks:

- `scripts/check.sh`: green; backend 564 passed, 1 deselected; frontend 430 passed, build green.
- `cd backend && uv run ruff format --check . && uv run ruff check . && uv run mypy`: green, 103 files formatted/linted,
  mypy no issues.

Acceptance criteria:

- `levenshtein("kitten", "sitting") == 3`: met in `test_levenshtein_and_fuzzy_distance`.
- Typo query `Radoihead` finds `Radiohead` via fallback, primary before fuzzy and no duplicates: met in
  `test_typo_query_finds_track_via_fuzzy_fallback` and `test_primary_matches_come_before_fuzzy_and_stay_unique`;
  artists/albums/playlists covered in `test_fuzzy_fallback_for_artists_albums_and_playlists`.
- Queries under 3 characters skip the fallback: met in `test_short_queries_skip_fuzzy_fallback` ("ac" does not match
  "AB"; "abd" does).
- `scripts/check.sh` green: met.

Deviations and open questions:

- `Radoihead` vs `Radiohead` is an adjacent transposition, which plain Levenshtein counts as 2 (above the 1-typo
  threshold for 9 characters). `levenshtein` therefore counts an adjacent swap as one edit (optimal string alignment /
  Damerau variant) so the acceptance example works; `kitten`/`sitting` still returns 3.
- The fallback requires at least 3 alphanumeric characters after normalization (spaces ignored). This keeps the
  existing `a_b` search from falsely fuzzy-matching `AB` while preserving the `>= 3` rule for real queries.
- `search_track_ids_fuzzy` takes an optional `exclude` collection so the API can pass primary ids directly; the
  documented three-argument call still works.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 564 passed (1 deselected), frontend 430 passed

No findings. Acceptance criteria are met and covered by tests; the documented OSA transposition deviation is needed
for the `Radoihead`/`Radiohead` acceptance case and keeps `kitten`/`sitting` at 3.
