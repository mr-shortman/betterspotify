# 027 Playlist entries: add, remove, reorder

Status: open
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

- [ ] Add [1, 2, 3] to an empty playlist → positions 0, 1, 2; add [4] at position 1 → order 1, 4, 2, 3
- [ ] Add [2, 5, 5] → `{added: 1, skipped: 1}`; unknown id 999 → 404 `track_not_found` and nothing added
- [ ] Remove [4] → order 1, 2, 3 with positions 0..2
- [ ] Reorder [3, 1, 2] → that order; [3, 1] or [3, 1, 2, 2] or [3, 1, 9] → 400 `order_mismatch`
- [ ] Collaborative playlist of A: B adds [7] → 200 (entry `added_by` B); B removes [7] → 204; B removes A's entry →
      403 and nothing removed; B reorders → 204
- [ ] Shared (not collaborative) playlist of A: B adds → 403 `forbidden`; A's private playlist: B adds → 404
- [ ] Each change bumps `updated_at`
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No duplicate entries, no gaps in positions.
- No partial removes.

## Report

(written by the implementer)

## Review

(written by the reviewer)
