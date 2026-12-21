# 081 Spotify import: preserve playlist order and take over addedAt

Status: done
Depends on: –
Milestone: M6

## Goal

A Spotify playlist import keeps the playlist order (already done via `position`) and additionally stores each track's
Spotify `addedAt`, applying it as the local playlist entry's `added_at`, so the playlist can be sorted like Spotify
(most recently added).

## Background

`backend/src/betterspotify/spotify.py` `_parse_web_track` reads title/artists/album/duration but drops the playlist
item's `addedAt` field (the playlist item is a dict with `itemV2` and `addedAt`; `addedAt` is an object with an
`isoString` ISO-8601 field). `confirm_spotify_import` calls `add_tracks`, which stamps every entry with `utcnow()`.

Design:

- `SpotifyTrack` gains `added_at: str | None` (ISO 8601). Parse `item.get("addedAt")` → `{"isoString": ...}`. CSV
  tracks get `None` (CSV exports carry no added date).
- Migration `0004` adds `source_added_at DateTime null` to `spotify_import_tracks`.
- `SpotifyImportTrack` model gains `source_added_at`; `create_spotify_import` stores it.
- `SpotifyImportTrackOut` gains `added_at: UtcDateTime | None` (mapped from `source_added_at`); `_track_out` fills it.
- `playlists.add_tracks` gains an optional `added_at: list[datetime] | None = None` parameter (same length as
  `track_ids`, default `utcnow()`), so existing callers are unchanged.
- `confirm_spotify_import` passes the per-track Spotify added dates (fallback `None` → now) to `add_tracks`, so the new
  playlist entries keep `position` order AND carry the Spotify added date.
- Frontend `frontend/src/lib/types.ts`: `SpotifyImportTrack` gains `added_at: string | null`.

## Files

- `backend/src/betterspotify/spotify.py`, `backend/src/betterspotify/models.py`,
  `backend/src/betterspotify/migrations/versions/0004_spotify_added_at.py` (new),
  `backend/src/betterspotify/spotify_import.py`, `backend/src/betterspotify/playlists.py`.
- `frontend/src/lib/types.ts`.
- Tests: `backend/tests/test_spotify_client.py` (parse addedAt from the fake playlist JSON), `test_spotify_confirm.py`
  (entry `added_at` equals the Spotify value, fallback now), `test_spotify_imports_api.py` (out model).

## Acceptance criteria

- [x] `_parse_web_track` returns `added_at` from the playlist item's `addedAt.isoString`; missing/absent → `None`.
- [x] `create_spotify_import` stores `source_added_at`; `SpotifyImportTrackOut.added_at` reflects it.
- [x] Confirm sets each `playlist_tracks.added_at` to the Spotify value (now when `None`); `position` order unchanged.
- [x] Migration 0004 applies and downgrades; `scripts/check.sh` green.

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change the matcher, review or confirm selection logic.
- Do not add a new sort UI (sorting by added_at already exists via `PlaylistEntry.added_at`).

## Report

- `backend/src/betterspotify/spotify.py`: `SpotifyTrack` gained `added_at` (ISO string, default `None`); `_parse_web_track` reads `addedAt.isoString`.
- `backend/src/betterspotify/models.py`: `SpotifyImportTrack` gained nullable `source_added_at`.
- `backend/src/betterspotify/migrations/versions/0004_spotify_added_at.py`: new migration adding/dropping `spotify_import_tracks.source_added_at`.
- `backend/src/betterspotify/spotify_import.py`: stores parsed `source_added_at`, exposes `added_at` in `SpotifyImportTrackOut`, and passes per-track dates to `add_tracks` (fallback `now`).
- `backend/src/betterspotify/playlists.py`: `add_tracks` accepts an optional `added_at` list matching `track_ids` and uses it for new entries.
- `frontend/src/lib/types.ts`: `SpotifyImportTrack` gained `added_at: string | null`.
- `backend/tests/test_spotify_client.py`, `test_spotify_confirm.py`, `test_spotify_imports_api.py`: tests for parsing `addedAt`, output model, confirm dates/order and CSV `None`.
- `backend/tests/test_models.py`, `test_api_tokens.py`: updated head-version assertions to 0004 and added a 0004 upgrade/downgrade test.
- `frontend/src/events/applyServerEvent.test.ts`, `frontend/src/import/spotifyCandidates.test.tsx`, `frontend/src/import/spotifyReview.test.tsx`: fixture builders include the new required `added_at` field.

Check commands:
- `scripts/check.sh`: green, backend 557 passed (1 deselected), frontend 430 passed, build green.

Acceptance criteria:
- `_parse_web_track` returns `added_at` from `addedAt.isoString`; missing → `None`: met (tested in `test_spotify_client.py`).
- `create_spotify_import` stores `source_added_at`; output `added_at` reflects it: met (tested in `test_spotify_imports_api.py`).
- Confirm sets entry `added_at` to Spotify value (now when `None`), position order unchanged: met (tested in `test_spotify_confirm.py`).
- Migration 0004 applies and downgrades; `scripts/check.sh` green: met (tested in `test_models.py`).

Deviations / notes: `source_added_at` is parsed from the ISO string to a naive UTC `datetime` when stored, matching the app's `DateTime` convention. Updated `test_models.py`/`test_api_tokens.py` head-version assertions and added the migration test because the new head is 0004; added `added_at: null` to frontend fixture builders because the type field is required.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: `scripts/check.sh` green, backend 557 passed (1 deselected), frontend 430 passed, build green
- Acceptance criteria: all met. `_parse_web_track` reads `addedAt.isoString` and returns `None` when absent;
  `create_spotify_import` stores `source_added_at` and the out model maps it to `added_at` as UTC `Z`; confirm
  passes per-track dates to `add_tracks` (fallback to `now`) and preserves `position` order; migration 0004 adds and
  drops `source_added_at` with an upgrade/downgrade test. Existing tests were only adjusted for the new migration
  head and required frontend fixture field, as reported.
- No findings.
