# 001 Database schema and initial migration

Status: open
Depends on: –
Milestone: M1

## Goal

All tables of SPEC appendix A exist as SQLAlchemy models and in one initial Alembic migration, including the FTS5 table.
The app migrates the database on startup and prepares the data directories.

## Background

- SPEC appendix A is the exact schema: table names, column names, types, nullability, defaults, foreign keys with
  `ON DELETE` behavior, unique constraints and indexes.
- Status-like columns are `String` plus a `CheckConstraint` listing the allowed values (no SQLAlchemy `Enum`).
- `sessions` is the table name, the class is `UserSession` (avoids clashing with SQLAlchemy's `Session`).
- `users.username` uses `String(32, collation="NOCASE")` with `unique=True`, so "Ada" and "ada" collide.
- Timestamps are naive UTC: `utcnow()` returns `datetime.now(UTC).replace(tzinfo=None)`. The API serializes them with a
  trailing `Z` through `UtcDateTime`.
- FTS5 cannot be expressed as a model. The migration creates it with `op.execute(...)`; Alembic autogenerate must ignore
  it and its shadow tables (`tracks_fts`, `tracks_fts_data`, `tracks_fts_idx`, `tracks_fts_content`,
  `tracks_fts_docsize`, `tracks_fts_config`).
- Generate the migration from an empty database, then edit it:
  `cd backend && rm -f /tmp/bs-empty.db && uv run alembic revision --autogenerate -m initial --rev-id 0001 -x url=sqlite:////tmp/bs-empty.db`.

## Files

- `backend/src/betterspotify/models.py`:
  - `utcnow() -> datetime`
  - tuples of allowed values: `ROLES`, `THEMES`, `LOCALES`, `TRACK_STATUSES`, `VISIBILITIES`, `JOB_TYPES`,
    `JOB_STATUSES`, `ITEM_STATUSES`
  - models `User`, `Invite`, `UserSession`, `Artist`, `Album`, `Track`, `Playlist`, `PlaylistTrack`, `PlaylistFollow`,
    `Like`, `PlayHistory`, `PlayerState` (table `player_state`), `ImportJob`, `ImportJobItem`, `ServerState` with
    `Mapped[...]`/`mapped_column`
  - relationships (`lazy="raise"` is not wanted; default lazy loading): `Track.artist`, `Track.album`,
    `Track.added_by_user`, `Album.artist`, `Playlist.owner`, `PlaylistTrack.track`, `PlaylistTrack.added_by_user`,
    `ImportJob.user`, `ImportJob.items` (`order_by=ImportJobItem.position`, `cascade="all, delete-orphan"`),
    `ImportJobItem.track`
  - `get_server_state(db: Session, key: str) -> str | None` and `set_server_state(db: Session, key: str, value: str) -> None`
    (insert or update, no commit)
- `backend/src/betterspotify/schemas.py` (new):
  - `UtcDateTime = Annotated[datetime, PlainSerializer(...)]` that renders `datetime(2026, 12, 20, 10, 0, 0)` as
    `"2026-12-20T10:00:00Z"` (seconds precision)
  - `class ApiModel(BaseModel)` with `model_config = ConfigDict(from_attributes=True)`
  - `UserRefOut(id, username)`, `UserOut(UserRefOut + role, created_at: UtcDateTime)`,
    `MeOut(UserOut + locale, theme, normalize_volume)` as in appendix B
- `backend/src/betterspotify/migrations/versions/0001_initial.py`: generated, then: add
  `op.execute("CREATE VIRTUAL TABLE tracks_fts USING fts5(title, artist, album, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')")`
  at the end of `upgrade()`, `DROP TABLE tracks_fts` at the start of `downgrade()`
- `backend/src/betterspotify/migrations/env.py`: pass `include_name=` to `context.configure` that skips tables whose name
  starts with `tracks_fts`
- `backend/src/betterspotify/main.py`, in `lifespan` before `yield`: `upgrade_to_head(app.state.engine)`, then delete
  and recreate `paths.tmp_dir(settings)`, and create `audio/`, `covers/`, `backups/` below `data_dir`
- `backend/tests/test_models.py` (new): cases below. Use the `client` fixture (startup runs the migration), then
  `client.app.state.sessionmaker()` for a session.

## Acceptance criteria

- [ ] After startup `sqlite_master` contains every table of appendix A plus `tracks_fts` and `alembic_version`
- [ ] `PRAGMA journal_mode` returns `wal` and `PRAGMA foreign_keys` returns `1` on a session connection
- [ ] Two tracks with the same `youtube_id` → `IntegrityError`; users "Ada" and "ada" → `IntegrityError`
- [ ] A status value outside the allowed list (e.g. `Track.status = "weird"`) → `IntegrityError` on flush
- [ ] Deleting a user deletes their sessions, playlists, likes, history, player state and import jobs, and sets
      `tracks.added_by` to NULL
- [ ] Deleting a track deletes its `playlist_tracks`, `likes` and `play_history` rows and sets
      `import_job_items.track_id` to NULL
- [ ] FTS: after `INSERT INTO tracks_fts(rowid, title, artist, album) VALUES (1, 'Halo', 'Beyoncé', NULL)`, the query
      `SELECT rowid FROM tracks_fts WHERE tracks_fts MATCH '"beyo"*'` returns 1 (diacritics removed, prefix search)
- [ ] `compare_metadata` between the migrated database and `Base.metadata` (with the same FTS name filter) returns `[]`
      — models and migration match
- [ ] `get_server_state` returns `None` for a missing key, `set_server_state` twice with the same key keeps one row
- [ ] `UtcDateTime` serializes as in Background; `utcnow().tzinfo is None`
- [ ] Startup empties `data/tmp/` (a file put there before startup is gone afterwards)
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No `Base.metadata.create_all()` anywhere, also not in tests: the schema comes only from migrations.
- No SQLite triggers for the FTS table (SPEC: written only through `catalog`).
- No SQLAlchemy `Enum` columns, no async SQLAlchemy.
- No columns or tables beyond appendix A.

## Report

(written by the implementer)

## Review

(written by the reviewer)
