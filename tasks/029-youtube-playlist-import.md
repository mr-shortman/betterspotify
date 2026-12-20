# 029 Import YouTube playlists and import into a target playlist

Status: open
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

- [ ] Fake playlist with 4 entries (one `[Private video]`, one already `ready` in the library, two new) → job
      `type: "playlist"`, `total: 4`, items: 1 `skipped`, 1 `reused`, 2 `queued`; a new private playlist named like the
      YouTube playlist with 3 entries in YouTube order; the job's `playlist_id` points to it
- [ ] After `run_until_idle` the job is `done` with `done: 3`, `skipped: 1`
- [ ] A new track created from a flat entry titled `Artist X - Song Y (Official Video)` has `needs_metadata` true; after
      the download, with full info `{"track": "Song Y", "artists": ["Artist X"], "album": "Album Z"}` its title is
      `Song Y`, album `Album Z`, `needs_metadata` false
- [ ] A track without `needs_metadata` keeps an edited title after a re-download (retry)
- [ ] Video into own playlist → track added; video into A's shared playlist by B → 403 and no job/track created;
      into A's private playlist → 404
- [ ] Video into a collaborative playlist of A by B → added with `added_by` B
- [ ] `scripts/check.sh` green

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

## Review

(written by the reviewer)
