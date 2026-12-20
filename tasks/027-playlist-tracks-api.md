# 027 Playlist entries: add, remove, reorder

Status: done
Depends on: 025
Milestone: M2

## Goal

Tracks can be added to, removed from and reordered in playlists, following the owner/collaborator rules; positions stay
contiguous and duplicates are skipped.

## Background

- SPEC §2 (collaborative rules), decision 13 (no duplicates), appendix B "Playlists".
- Add `{track_ids, position?}`: unknown track id → 404 `track_not_found` (nothing added); duplicates inside the request
  are reduced to their first occurrence; tracks already in the playlist are skipped and counted. New entries are inserted
  at `position` (clamped to 0..len; default end) in request order, later entries shift. `added_by = user.id`,
  `added_at = utcnow()`. Non-ready tracks may be added. Returns `{added, skipped}`.
- Remove `{track_ids}`: ids not in the playlist are ignored; if any of the present entries may not be removed by the user
  (`can_remove_entry`) → 403 `forbidden` and nothing is removed. Renumber positions 0..n−1.
- Reorder `{track_ids}`: must be exactly the set of current track ids (same length, no duplicates) → else 400
  `order_mismatch`; positions = index in the list.
- Every successful change calls `touch`. Permission failures: not visible → 404 `playlist_not_found`; visible but no
  add/reorder right → 403 `forbidden`.
- `position` has a unique meaning only per playlist; there is no unique index on it, so update positions in Python inside
  one transaction.

## Files

- `backend/src/betterspotify/playlists.py`:
  `add_tracks(db, playlist, track_ids: list[int], user, position: int | None = None) -> tuple[int, int]`,
  `remove_tracks(db, playlist, track_ids: list[int], user) -> None`,
  `reorder_tracks(db, playlist, track_ids: list[int]) -> None`, `renumber(db, playlist) -> None`
- `backend/src/betterspotify/api/playlists.py`: `POST` and `DELETE /api/playlists/{id}/tracks`,
  `PATCH /api/playlists/{id}/tracks/order`
- `backend/tests/test_playlist_tracks.py` (new)

## Acceptance criteria

- [x] Add [1, 2, 3] to an empty playlist → positions 0, 1, 2; add [4] at position 1 → order 1, 4, 2, 3
- [x] Add [2, 5, 5] → `{added: 1, skipped: 1}`; unknown id 999 → 404 `track_not_found` and nothing added
- [x] Remove [4] → order 1, 2, 3 with positions 0..2
- [x] Reorder [3, 1, 2] → that order; [3, 1] or [3, 1, 2, 2] or [3, 1, 9] → 400 `order_mismatch`
- [x] Collaborative playlist of A: B adds [7] → 200 (entry `added_by` B); B removes [7] → 204; B removes A's entry →
      403 and nothing removed; B reorders → 204
- [x] Shared (not collaborative) playlist of A: B adds → 403 `forbidden`; A's private playlist: B adds → 404
- [x] Each change bumps `updated_at`
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No duplicate entries, no gaps in positions.
- No partial removes.

## Report

(written by the implementer)

### Changed files

- `backend/src/betterspotify/playlists.py`: added `add_tracks`, `remove_tracks`, `reorder_tracks`, `renumber` and a
  private `_entries` helper; all changes `touch` the playlist and commit in one transaction.
- `backend/src/betterspotify/api/playlists.py`: added `POST /{id}/tracks` (200 `{added, skipped}`),
  `DELETE /{id}/tracks` (204) and `PATCH /{id}/tracks/order` (204) with the permission checks from SPEC §2.
- `backend/tests/test_playlist_tracks.py` (new): 9 tests covering every acceptance criterion.
- `tasks/027-playlist-tracks-api.md`: status and report.

### Check commands

- `scripts/check.sh`: green (backend 288 passed, 1 deselected network test; mypy clean; ruff clean; frontend typecheck
  clean, 77 tests passed, vite build ok).

### Acceptance criteria

All met (checked above). Details:

- Add positions: new entries are merged into the current order at the clamped position (0..len, default end) and all
  positions reassigned, so no gaps and no duplicates are possible.
- Duplicates in the request are reduced to their first occurrence (`dict.fromkeys`); tracks already in the playlist are
  skipped and counted; an unknown track id raises 404 `track_not_found` before anything is added.
- Remove: ids not in the playlist are ignored; every present entry is checked with `can_remove_entry` before any delete,
  so a 403 removes nothing; remaining entries are renumbered 0..n-1.
- Reorder: the list must be exactly the current set of track ids (length and set equality), else 400 `order_mismatch`;
  positions become the list index.
- Permissions: not visible → 404 `playlist_not_found` (via `get_visible_playlist`); visible without add/remove/reorder
  right → 403 `forbidden`. Collaborators may only remove entries they added.
- `updated_at` is bumped by `touch` on every successful change (tested for add, remove and reorder).

### Deviations and open questions

- None. Note: the task did not name an event publication for playlist changes; task 025 also publishes no playlist
  events, so none were added here. If frontend live sync needs them, a later task should add them.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 302 passed (1 network deselected), mypy clean, ruff clean, frontend typecheck/build clean, frontend 77 passed
Findings: none. All acceptance criteria verified in code and tests; API paths, payloads, status codes and error codes match SPEC appendix B/C, permissions match SPEC §2, all changes touch `updated_at` and commit once, no out-of-scope changes or new dependencies.

Status: done
