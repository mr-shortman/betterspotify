# 006 Catalog: names, artists, albums, search index

Status: done
Depends on: 001
Milestone: M1

## Goal

One module owns artist/album identity and the FTS5 index: normalized names, get-or-create, (re)indexing tracks and
removing artists/albums without tracks. Every later write path uses it.

## Background

- SPEC §4 and appendix A (`artists`, `albums`, `tracks_fts`).
- `normalize_name`: `unicodedata.normalize("NFKD", s)`, drop combining characters, `casefold()`, replace every run of
  characters that are not alphanumeric (`str.isalnum`) with one space, strip.
- FTS rows: `rowid` = `tracks.id`, columns `title`, `artist` (artist name), `album` (album title or empty string).
- `fts_query`: split the user text into words with the same normalization (`normalize_name(text).split()`), quote each
  word and append `*` (prefix), join with spaces (FTS5 AND). No words → `None`. Quoting prevents FTS syntax errors from
  user input like `AC/DC` or `"`.

## Files

- `backend/src/betterspotify/catalog.py` (new):
  ```python
  def normalize_name(name: str) -> str: ...
  def get_or_create_artist(db: Session, name: str) -> Artist: ...
      # strips name; ValueError if normalize_name(name) == ""; existing match by name_normalized wins (name unchanged)
  def get_or_create_album(db: Session, artist: Artist, title: str, year: int | None = None) -> Album: ...
      # match by (artist_id, title_normalized); sets year on an existing album only if its year is None
  def reindex_tracks(db: Session, track_ids: Iterable[int]) -> None: ...
      # flush; delete the rows for these ids from tracks_fts; insert current values for tracks that still exist
  def remove_from_index(db: Session, track_ids: Iterable[int]) -> None: ...
  def delete_orphans(db: Session) -> None: ...
      # flush; delete albums without tracks, then artists without tracks and without albums
  def fts_query(text: str) -> str | None: ...
  def search_track_ids(db: Session, text: str, limit: int) -> list[int]: ...
      # ids ordered by bm25 rank (best first); [] if fts_query is None
  ```
  Use `sqlalchemy.text(...)` with bound parameters for the FTS statements. None of the functions commits.
- `backend/tests/test_catalog.py` (new)

## Acceptance criteria

- [x] `normalize_name("  Beyoncé ")` → `beyonce`; `normalize_name("AC/DC")` → `ac dc`; `normalize_name("Sigur Rós!!")`
      → `sigur ros`; `normalize_name("---")` → `""`
- [x] `get_or_create_artist(db, "Beyoncé")` then `get_or_create_artist(db, "beyonce")` → same row, name stays `Beyoncé`
- [x] `get_or_create_artist(db, "  ")` → `ValueError`
- [x] Same album title for two different artists → two albums; same artist + `"Album"`/`"album "` → one album; year is
      filled in once and not overwritten
- [x] After `reindex_tracks`, `search_track_ids(db, "beyo hal", 10)` finds a track "Halo" by "Beyoncé";
      `search_track_ids(db, "AC/DC", 10)` finds a track by "AC/DC" and does not raise; `search_track_ids(db, '"', 10)` → `[]`
- [x] After renaming a track's title in the DB and calling `reindex_tracks` again, the old title no longer matches and the
      new one does; calling it twice does not create duplicate rows (`SELECT count(*) FROM tracks_fts`)
- [x] `remove_from_index` removes the row; `delete_orphans` removes an artist whose only track was deleted and keeps
      artists that still have tracks
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No SQLite triggers. No commits inside these functions.
- No fuzzy matching beyond the normalization.

## Report

**Changed files**

- `backend/src/betterspotify/catalog.py` (new): `normalize_name`, `get_or_create_artist`, `get_or_create_album`,
  `reindex_tracks`, `remove_from_index`, `delete_orphans`, `fts_query`, `search_track_ids`; FTS statements use
  `sqlalchemy.text` with bound parameters; no function commits.
- `backend/tests/test_catalog.py` (new): 16 tests covering every acceptance criterion.

**Checks**

- `scripts/check.sh`: green — backend ruff format/check and mypy clean, 115 passed; frontend typecheck, 5 tests and
  build green.

**Acceptance criteria**: all 8 met (checked above).

- `normalize_name`: parametrized test covers `"  Beyoncé "`, `"AC/DC"`, `"Sigur Rós!!"`, `"---"`.
- Artist get-or-create matches by `name_normalized`, stored name stays `Beyoncé`; `"  "` raises `ValueError`.
- Albums match by (artist, normalized title): same title for two artists gives two rows; `"Renaissance"`/`"renaissance "`
  for one artist gives one row; year is filled once and never overwritten.
- FTS: after `reindex_tracks`, `"beyo hal"` finds "Halo" by "Beyoncé"; `"AC/DC"` finds the AC/DC track without
  raising; `'"'` and empty input give `[]`; renaming plus re-indexing replaces the row; repeated re-indexing keeps
  `SELECT count(*) FROM tracks_fts` unchanged; a track without album is indexed with album `''`.
- `remove_from_index` drops the row; `delete_orphans` removes the artist whose only track was deleted (and its empty
  album) and keeps artists that still have tracks.

**Deviations / decisions**

- `get_or_create_artist` flushes after insert so `artist.id` is usable immediately; `get_or_create_album` matches by
  `artist_id`, which needs it for a freshly created artist. Flush only, no commit.
- `get_or_create_album` raises `ValueError` for an empty normalized title, symmetric with artists; the task only
  specified that for artists.
- `search_track_ids` applies the limit in SQL (`LIMIT :limit`), ordered by `bm25` best-first.
- The query parameter is named `text` as in the task signature; inside those functions SQLAlchemy's helper is
  referenced as `sqlalchemy.text` to avoid shadowing.

**Open questions**: none.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 115 passed, frontend 5 passed
No findings.
