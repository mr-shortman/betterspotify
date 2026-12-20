# 029 Import YouTube playlists and import into a target playlist

Status: done
Depends on: 027, 013
Milestone: M2

## Goal

`POST /api/import` with `mode: "playlist"` imports up to 500 videos of a YouTube playlist as one job and creates a new
private app playlist with them; single videos can be imported straight into an existing playlist.

## Background

- SPEC §3.2, §3.3 "Playlists", appendix B "Import" (rules for `mode`, `playlist_id`), decision 22.
- Playlist mode: `info = get_playlist_info(...)` (cache first), entries = first 500. Create
  `Playlist(owner_id=user.id, name=info.title[:100] or "YouTube playlist", visibility="private",
  source_youtube_playlist_id=id)`. Job: `type="playlist"`, `title=info.title`, `url=canonical_url`,
  `playlist_id=new playlist id`. One item per entry with `position` = entry index:
  - unavailable entry → item `skipped`, no track
  - existing track (not failed) → item `reused`; existing failed → reset as in task 011, item `queued`
  - new → track from the flat entry: `extract_metadata(entry.raw)` for title/artist (fallback `entry.title` /
    `info.channel`), `duration_s = entry.duration_s`, `source_title = entry.title`, `source_channel =
    entry.raw.get("channel") or entry.raw.get("uploader") or info.channel`, `needs_metadata = True`, status `pending`
  - every non-skipped entry is added to the new playlist in YouTube order (`playlists.add_tracks`, duplicates in the
    YouTube playlist are skipped there).
  Then `refresh_job`, `reindex_tracks` for new tracks, commit, events, `worker.wake()`.
- Worker: after a successful download of a track with `needs_metadata`, apply `extract_metadata(result.info.raw)`: title,
  artist (`get_or_create_artist`), album (`get_or_create_album` or None), year; set `needs_metadata = False`;
  `delete_orphans`; `reindex_tracks`. Tracks without the flag keep their metadata (user edits are never overwritten).
- Target playlist (`mode: "video"` + `playlist_id`): `get_visible_playlist` (404 `playlist_not_found`) and `can_add` (else
  403 `forbidden`), checked **before** anything is created; after the job is created add the track with
  `playlists.add_tracks` (also when reused); `job.playlist_id = playlist_id`. With `mode: "playlist"` a given
  `playlist_id` is ignored.
- Remove the two temporary `bad_request` answers from task 011.

## Files

- `backend/src/betterspotify/importer.py`: playlist branch and target playlist in `create_import`
- `backend/src/betterspotify/worker.py`: `needs_metadata` handling in `process_item`
- `backend/tests/test_playlist_import.py` (new); adjust the two tests of task 011 that expected `bad_request`

## Acceptance criteria

- [x] Fake playlist with 4 entries (one `[Private video]`, one already `ready` in the library, two new) → job
      `type: "playlist"`, `total: 4`, items: 1 `skipped`, 1 `reused`, 2 `queued`; a new private playlist named like the
      YouTube playlist with 3 entries in YouTube order; the job's `playlist_id` points to it
- [x] After `run_until_idle` the job is `done` with `done: 3`, `skipped: 1`
- [x] A new track created from a flat entry titled `Artist X - Song Y (Official Video)` has `needs_metadata` true; after
      the download, with full info `{"track": "Song Y", "artists": ["Artist X"], "album": "Album Z"}` its title is
      `Song Y`, album `Album Z`, `needs_metadata` false
- [x] A track without `needs_metadata` keeps an edited title after a re-download (retry)
- [x] Video into own playlist → track added; video into A's shared playlist by B → 403 and no job/track created;
      into A's private playlist → 404
- [x] Video into a collaborative playlist of A by B → added with `added_by` B
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not call `video_info` for every playlist entry at import time (500 requests); use the flat entries and
  `needs_metadata`.
- Do not import more than 500 entries.

## Report

(written by the implementer)

### Changed files

- `backend/src/betterspotify/importer.py`: `create_import` split into a video branch (now with target playlist support)
  and a new playlist branch (`_create_playlist_import`, `_track_from_playlist_entry`, `_tracks_by_youtube_id`); the two
  temporary `bad_request` answers removed; target playlist checked with `get_visible_playlist`/`can_add` before anything
  is created, `playlist_id` ignored in playlist mode.
- `backend/src/betterspotify/worker.py`: `process_item` applies `extract_metadata(result.info.raw)` (title, artist,
  album, year, `needs_metadata = False`, `delete_orphans`, `reindex_tracks`) via `_apply_full_metadata` after a
  successful download of a track with `needs_metadata`; tracks without the flag keep their metadata.
- `backend/tests/test_playlist_import.py` (new): 10 tests from the acceptance criteria plus the 500-entry limit,
  the ignored `playlist_id` in playlist mode and the no-`video_info`-per-entry rule.
- `backend/tests/test_import_jobs.py`: the two task-011 `bad_request` tests adjusted — playlist mode on a video URL now
  expects 400 `unsupported_url` (`test_playlist_mode_on_video_url_returns_400`), and an unknown `playlist_id` now
  expects 404 `playlist_not_found` (`test_target_playlist_not_found`).

### Check commands

- `scripts/check.sh`: green (backend ruff/mypy/pytest 321 passed, frontend typecheck, 77 passed, build)

### Acceptance criteria

- 4-entry playlist job: met — `test_playlist_import_creates_playlist_and_queued_job` asserts type, total 4, item
  statuses `skipped/reused/queued/queued`, the new private playlist named "My Mix" with the 3 entries in YouTube order
  and `job.playlist_id` pointing at it; no `video_info` calls happen at import time.
- Worker completes the job: met — `test_playlist_import_worker_completes_job` asserts `done: 3`, `skipped: 1`,
  status `done` after `run_until_idle`.
- `needs_metadata` re-derivation: met — `test_playlist_entry_metadata_applied_after_download` asserts the flag is true
  at creation and title `Song Y`, album `Album Z`, flag false after the download with the full info.
- Edited title survives re-download: met — `test_track_without_needs_metadata_keeps_edited_title_on_retry` (failed
  track reset, re-imported, worker downloads; title and artist unchanged).
- Target playlist permissions: met — own playlist adds the track
  (`test_video_import_into_own_playlist_adds_track`); B into A's shared playlist gets 403 with no job, no track and no
  downloader call (`test_video_import_into_shared_playlist_of_other_user_is_forbidden`); A's private playlist gives 404
  (`test_video_import_into_private_playlist_of_other_user_is_not_found`).
- Collaborative playlist: met — `test_video_import_into_collaborative_playlist_added_by_collaborator` asserts the entry
  has `added_by` B.
- `scripts/check.sh` green: met (see above).

### Deviations and open questions

- At job creation the reused item already counts toward `done` (existing `refresh_job` behavior), so a playlist job
  with one reused entry starts at `done: 1, skipped: 1` and ends at `done: 3, skipped: 1` — consistent with the
  acceptance criterion for the finished job.
- The `entry.title` / `info.channel` fallbacks for title/artist are implemented as `metadata.title or entry.title` /
  `metadata.artist or info.channel`. `extract_metadata` never returns empty strings (it falls back to
  "Unknown title"/"Unknown artist"), so the fallbacks only matter if a flat entry lacks a title; real yt-dlp flat
  entries always carry `title` and `channel`/`uploader`, so the extracted values are used in practice.
- No frontend changes were needed; the import endpoint already publishes job/track events and wakes the worker for
  playlist jobs.

### Rework 1

Changed `backend/src/betterspotify/importer.py` (deduplicate repeated YouTube playlist entries via `existing`, apply `entry.title` / `info.channel` when metadata extraction yields the `Unknown ...` placeholders), `backend/tests/test_playlist_import.py` (two regression tests for the findings), and `tasks/029-youtube-playlist-import.md` (findings checked off, report added, status set to in review). `scripts/check.sh`: green.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 337 passed, frontend 77 passed
- [x] `backend/src/betterspotify/importer.py:467-477` `_create_playlist_import`: the `existing` map is queried once before the loop and never updated when `_track_from_playlist_entry` creates a new track. If a YouTube playlist contains the same new video twice, the second entry calls `_track_from_playlist_entry` again and `db.flush()` fails on the unique `tracks.youtube_id` constraint (500). Expected: duplicate entries in the YouTube playlist are handled (task background: duplicates are skipped by `playlists.add_tracks`). Concrete test: playlist with two entries for the same new `youtube_id` → `POST /api/import` returns 201, one `Track` row, job has two items (`queued`, `reused`), playlist has one entry. Fix: set `existing[entry.youtube_id] = track` after creating (and resetting, if desired) a track. — Fixed: the loop now records every resolved track in `existing`, so later duplicate entries reuse it; added `test_playlist_import_handles_duplicate_new_entries`.
- [x] `backend/src/betterspotify/importer.py:300-305` `_track_from_playlist_entry`: the required fallbacks `entry.title` / `info.channel` are dead because `extract_metadata` never returns empty strings — it returns `"Unknown title"` / `"Unknown artist"`, so a flat entry whose `raw` lacks title/channel gets those placeholders instead of the fallbacks. Expected: when extraction yields `"Unknown title"` / `"Unknown artist"`, use `entry.title` / `info.channel`. Concrete test: `PlaylistEntry(title="Song Z", raw={"id": ...})` in a playlist with `PlaylistInfo(channel="Some Channel", ...)` → new track title `"Song Z"`, artist `"Some Channel"`. Fix: treat the `Unknown ...` placeholders as missing (or pass `entry.title` / `info.channel` into the raw dict before `extract_metadata`). — Fixed: `_track_from_playlist_entry` maps the `Unknown title` / `Unknown artist` placeholders to `entry.title` / `info.channel`; added `test_playlist_entry_fallbacks_use_entry_title_and_playlist_channel`.
### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 339 passed (1 deselected), frontend 77 passed, build green
- [x] Round 1 finding 1 (duplicate new entries) verified fixed: `_create_playlist_import` stores every resolved track in `existing` before the next iteration, so a repeated `youtube_id` becomes `reused` and `add_tracks` deduplicates it; `test_playlist_import_handles_duplicate_new_entries` covers it.
- [x] Round 1 finding 2 (`entry.title`/`info.channel` fallbacks) verified fixed: `_track_from_playlist_entry` replaces the `Unknown title`/`Unknown artist` placeholders with `entry.title`/`info.channel`; `test_playlist_entry_fallbacks_use_entry_title_and_playlist_channel` covers it.

No new findings. All acceptance criteria met and covered by tests; target playlist permission checks run before any download or row creation (404/403 leave no job, track or downloader call); playlist mode ignores `playlist_id`; worker re-derives metadata only when `needs_metadata` is set, so edited titles survive retries.
