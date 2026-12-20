# 025 Playlists API: CRUD, visibility, follow

Status: done
Depends on: 014
Milestone: M2

## Goal

Users can create, read, update and delete their playlists, set them private/shared/collaborative, list their library
(own + followed) and discover others' shared playlists, and follow/unfollow them. Permission rules live in one module.

## Background

- SPEC §2 (playlist visibility, follow), §6.2 (discover), appendix A (`playlists`, `playlist_tracks`,
  `playlist_follows`), appendix B "Playlists" (objects `Playlist`, `PlaylistEntry`, permissions).
- `Playlist` fields: `track_count` = entries; `duration_s` = sum of `duration_s` of ready tracks in it;
  `cover_youtube_ids` = youtube ids of the first 4 entries by position whose track `has_cover` (distinct);
  `has_custom_cover` = `cover_path is not None`; `followed` = the user follows it; `is_owner`; `can_add`;
  `can_reorder`. Compute for a list of playlists with grouped queries (no N+1).
- `GET /api/playlists?scope=library` (default): own + followed, `updated_at` desc. `scope=discover`: other users'
  `shared`/`collaborative` playlists the user does not follow, `updated_at` desc.
- Detail: entries by position; `PlaylistEntry.can_remove` per entry; tracks serialized with `track_outs`.
- Validation: `name` stripped 1–100; `description` ≤ 1000 (default `""`); `visibility` one of the three. Changing to
  `private` deletes all follows of the playlist. Every change sets `updated_at = utcnow()` (`touch`).
- Follow: only for others' shared/collaborative playlists, else 400 `cannot_follow`; idempotent; unfollow idempotent.
- Others' private playlist (and unknown id) → 404 `playlist_not_found` for every endpoint; visible but not owner →
  PATCH/DELETE 403 `forbidden`.

## Files

- `backend/src/betterspotify/playlists.py` (new):
  ```python
  def can_see(p: Playlist, user: User) -> bool: ...
  def can_add(p: Playlist, user: User) -> bool: ...
  def can_reorder(p: Playlist, user: User) -> bool: ...
  def can_remove_entry(p: Playlist, entry: PlaylistTrack, user: User) -> bool: ...
  def get_visible_playlist(db: Session, playlist_id: int, user: User) -> Playlist: ...   # 404 playlist_not_found
  def require_owner(p: Playlist, user: User) -> None: ...                                # 403 forbidden
  def touch(p: Playlist) -> None: ...
  class PlaylistOut(ApiModel): ...; class PlaylistEntryOut(ApiModel): ...; class PlaylistDetailOut(PlaylistOut): entries: list[PlaylistEntryOut]
  def playlist_outs(db: Session, playlists: Sequence[Playlist], user: User) -> list[PlaylistOut]: ...
  def playlist_detail_out(db: Session, playlist: Playlist, user: User) -> PlaylistDetailOut: ...
  ```
- `backend/src/betterspotify/api/playlists.py` (new): `GET/POST /api/playlists`, `GET/PATCH/DELETE /api/playlists/{id}`,
  `PUT/DELETE /api/playlists/{id}/follow`
- `backend/tests/test_playlists_api.py` (new): permission matrix as a parametrized test

## Acceptance criteria

- [x] Create → 201 with `visibility: "private"`, `is_owner: true`, `can_add: true`, `track_count: 0`
- [x] Permission matrix for user B on A's playlist: private → GET 404; shared → GET 200, `can_add` false,
      `can_reorder` false, PATCH 403; collaborative → `can_add` and `can_reorder` true, PATCH 403, DELETE 403
- [x] `scope=library` for B lists B's playlists and the ones B follows; `scope=discover` lists A's shared and
      collaborative playlists not followed by B, never A's private ones
- [x] Follow A's shared playlist → appears in B's library with `followed: true`; following own or private → 400
      `cannot_follow`; A sets it to private → B's follow is gone
- [x] `cover_youtube_ids` has at most 4 entries in position order and skips tracks without cover (insert entries directly
      in the test); `duration_s` counts only ready tracks
- [x] Name `""` → 422; name of 101 chars → 422
- [x] DELETE by owner → 204 and entries/follows are gone
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No adding/removing/reordering tracks yet (task 027), no covers (task 028).

## Report

- Changed files:
  - `backend/src/betterspotify/playlists.py`: permission helpers, visibility lookup, owner check, touch, playlist/entry output models and grouped output queries.
  - `backend/src/betterspotify/api/playlists.py`: list/create/get/patch/delete/follow/unfollow endpoints with validation and private-follow cleanup.
  - `backend/tests/test_playlists_api.py`: CRUD, parametrized permission matrix, scopes, follow rules, output aggregation, validation and delete tests.
- Checks: `scripts/check.sh`: green (backend all passed, frontend 77 passed, build green).
- Acceptance criteria:
  - [x] Create → 201 with `visibility: "private"`, `is_owner: true`, `can_add: true`, `track_count: 0`
  - [x] Permission matrix for user B on A's playlist: private → GET 404; shared → GET 200, `can_add` false, `can_reorder` false, PATCH 403; collaborative → `can_add` and `can_reorder` true, PATCH 403, DELETE 403
  - [x] `scope=library` for B lists B's playlists and the ones B follows; `scope=discover` lists A's shared and collaborative playlists not followed by B, never A's private ones
  - [x] Follow A's shared playlist → appears in B's library with `followed: true`; following own or private → 400 `cannot_follow`; A sets it to private → B's follow is gone
  - [x] `cover_youtube_ids` has at most 4 entries in position order and skips tracks without cover (insert entries directly in the test); `duration_s` counts only ready tracks
  - [x] Name `""` → 422; name of 101 chars → 422
  - [x] DELETE by owner → 204 and entries/follows are gone
  - [x] `scripts/check.sh` green
- Deviations: for `PUT /api/playlists/{id}/follow`, another user's private playlist returns 400 `cannot_follow` (SPEC appendix B and the follow acceptance criterion); GET/PATCH/DELETE/unfollow still hide other users' private playlists with 404 `playlist_not_found`, and unknown ids are always 404.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 279 passed (1 deselected, network), frontend 77 passed, build green
- No findings. All acceptance criteria met and covered by `backend/tests/test_playlists_api.py`; implementation matches SPEC §2, appendix A/B/C (including the documented `cannot_follow` exception for private playlists on follow).
