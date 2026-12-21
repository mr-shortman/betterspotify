# 081 Spotify import: preserve playlist order and take over addedAt

Status: open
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

- [ ] `_parse_web_track` returns `added_at` from the playlist item's `addedAt.isoString`; missing/absent → `None`.
- [ ] `create_spotify_import` stores `source_added_at`; `SpotifyImportTrackOut.added_at` reflects it.
- [ ] Confirm sets each `playlist_tracks.added_at` to the Spotify value (now when `None`); `position` order unchanged.
- [ ] Migration 0004 applies and downgrades; `scripts/check.sh` green.

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change the matcher, review or confirm selection logic.
- Do not add a new sort UI (sorting by added_at already exists via `PlaylistEntry.added_at`).

## Report

(written by the implementer)

## Review

(written by the reviewer)
