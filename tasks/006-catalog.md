# 006 Catalog: names, artists, albums, search index

Status: open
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

- [ ] `normalize_name("  Beyoncé ")` → `beyonce`; `normalize_name("AC/DC")` → `ac dc`; `normalize_name("Sigur Rós!!")`
      → `sigur ros`; `normalize_name("---")` → `""`
- [ ] `get_or_create_artist(db, "Beyoncé")` then `get_or_create_artist(db, "beyonce")` → same row, name stays `Beyoncé`
- [ ] `get_or_create_artist(db, "  ")` → `ValueError`
- [ ] Same album title for two different artists → two albums; same artist + `"Album"`/`"album "` → one album; year is
      filled in once and not overwritten
- [ ] After `reindex_tracks`, `search_track_ids(db, "beyo hal", 10)` finds a track "Halo" by "Beyoncé";
      `search_track_ids(db, "AC/DC", 10)` finds a track by "AC/DC" and does not raise; `search_track_ids(db, '"', 10)` → `[]`
- [ ] After renaming a track's title in the DB and calling `reindex_tracks` again, the old title no longer matches and the
      new one does; calling it twice does not create duplicate rows (`SELECT count(*) FROM tracks_fts`)
- [ ] `remove_from_index` removes the row; `delete_orphans` removes an artist whose only track was deleted and keeps
      artists that still have tracks
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No SQLite triggers. No commits inside these functions.
- No fuzzy matching beyond the normalization.

## Report

(written by the implementer)

## Review

(written by the reviewer)
