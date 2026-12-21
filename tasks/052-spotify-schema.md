# 052 Schema: Spotify imports, remembered matches, playlist source column

Status: done
Depends on: –
Milestone: M4

## Goal

Migration `0002` adds the tables `spotify_imports`, `spotify_import_tracks`, `spotify_track_matches` and the column
`playlists.source_spotify_playlist_id`, with matching ORM models. Existing data survives the upgrade.

## Background

- SPEC appendix A (the three new tables, `playlists.source_spotify_playlist_id`), §3.6, decision 30.
- **Write the migration by hand** (`op.create_table`, `op.create_index`, `op.add_column`), in the style of `0001`:
  `revision = "0002"`, `down_revision = "0001"`, file `migrations/versions/0002_spotify.py`. `test_models_match_migration`
  must still compare empty.
- **Never recreate an existing table** (no `batch_alter_table` / move-and-copy on `playlists` or any other old table):
  connections run with `PRAGMA foreign_keys=ON` inside the migration transaction, so dropping the old table during a
  recreate would cascade-delete `playlist_tracks`, `playlist_follows` and set `import_jobs.playlist_id` to NULL. SQLite
  adds a nullable column with plain `ALTER TABLE ADD COLUMN`, which is what `op.add_column` does.
- Import jobs created from a Spotify import use the existing job type `playlist` (no change to `ck_import_jobs_type`,
  for the same reason).
- Models (`models.py`, same style as the existing ones: `Mapped[...]`, `_in_check`, explicit index names):
  - constants `SPOTIFY_SOURCES = ("link", "csv")`, `SPOTIFY_IMPORT_STATUSES = ("searching", "review", "imported")`,
    `SEARCH_STATUSES = ("pending", "done", "failed")`
  - `SpotifyImport` (`spotify_imports`): columns as in appendix A; checks `ck_spotify_imports_source`,
    `ck_spotify_imports_status`; index `ix_spotify_imports_user_id`; `total`/`searched` default 0 with
    `server_default=text("0")`, `truncated` default false with `server_default=text("0")`;
    relationships `user: Mapped[User]`, `tracks: Mapped[list[SpotifyImportTrack]]` (`order_by=position`,
    `cascade="all, delete-orphan"`)
  - `SpotifyImportTrack` (`spotify_import_tracks`): `artists: Mapped[list[str]]` and
    `candidates: Mapped[list[dict[str, Any]]]` as `JSON` (candidates default `list` and `server_default=text("'[]'")`),
    `search_status` default `"pending"` with `server_default=text("'pending'")`; check
    `ck_spotify_import_tracks_search_status`; indexes `ix_spotify_import_tracks_import_position` (`import_id`,
    `position`) and `ix_spotify_import_tracks_search_status`
  - `SpotifyTrackMatch` (`spotify_track_matches`): `spotify_track_id` PK, `youtube_id`, `updated_at`
  - `Playlist.source_spotify_playlist_id: Mapped[str | None]`
- Assigning a new list to a JSON column is how code changes it later (`row.candidates = [...]`), so no
  `MutableList` is needed.

## Files

- `backend/src/betterspotify/models.py`: the models and constants above
- `backend/src/betterspotify/migrations/versions/0002_spotify.py` (new)
- `backend/tests/test_models.py`: extend `test_all_tables_created`; add the cases below

## Acceptance criteria

- [x] After startup the three new tables exist and `playlists` has `source_spotify_playlist_id`;
      `alembic_version` is `0002`
- [x] `test_models_match_migration` still passes (models and migrations compare empty)
- [x] Upgrade test: a fresh database upgraded to `0001` with a user, a track, a playlist with that track, a follow and an
      import job with one item, then upgraded to `head` → every row is still there, `import_jobs.playlist_id` unchanged,
      `source_spotify_playlist_id` NULL
- [x] Deleting a user deletes their Spotify imports and those imports' tracks; deleting an import deletes its tracks;
      deleting the job or playlist an import points to sets `job_id`/`playlist_id` to NULL
- [x] `status = "other"` on `spotify_imports` and `search_status = "other"` on `spotify_import_tracks` violate the check
      constraints
- [x] A `SpotifyImportTrack` saved without `candidates` reads back `[]` and `search_status` `pending`
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not edit `0001_initial.py`.
- No `batch_alter_table` on existing tables; do not touch `ck_import_jobs_type`.
- No API or business logic in this task.

## Report

- `backend/src/betterspotify/models.py`: added Spotify constants, `SpotifyImport`, `SpotifyImportTrack`,
  `SpotifyTrackMatch` models and `Playlist.source_spotify_playlist_id`.
- `backend/src/betterspotify/migrations/versions/0002_spotify.py`: hand-written `0002` migration creating the three
  tables/indexes and adding `playlists.source_spotify_playlist_id` with plain `op.add_column`; no recreate or job type
  change.
- `backend/tests/test_models.py`: extended `test_all_tables_created` and added startup schema, 0001→head upgrade with
  preserved rows, cascade/set-null, check-constraint and JSON/default tests.

Check: `scripts/check.sh`: green, backend 488 passed (1 deselected), frontend 278 passed, build green.

Acceptance criteria:
- [x] After startup the three new tables exist, `playlists` has `source_spotify_playlist_id`, `alembic_version` is `0002`.
- [x] `test_models_match_migration` passes with empty diff.
- [x] Upgrade test from `0001` with existing rows preserves all rows, keeps `import_jobs.playlist_id`, and leaves
  `source_spotify_playlist_id` NULL.
- [x] Deleting a user deletes imports and their tracks; deleting an import deletes its tracks; deleting its job or
  playlist nulls `job_id`/`playlist_id`.
- [x] `status = "other"` and `search_status = "other"` violate the check constraints.
- [x] Track saved without `candidates` reads back `[]` with `search_status = "pending"`.
- [x] `scripts/check.sh` green.

Deviations: none. Open questions: none.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 488 passed (1 deselected), frontend 278 passed, build green
Findings: 0. All acceptance criteria reviewed and met: migration 0002 is hand-written with plain `op.add_column`, models match appendix A and `compare_metadata` compares empty, upgrade preserves existing rows and leaves `import_jobs.playlist_id` intact, cascade/set-null and check constraints are covered by tests.
