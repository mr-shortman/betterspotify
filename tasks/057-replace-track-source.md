# 057 Replace the YouTube source of a track

Status: done
Depends on: 052
Milestone: M4

## Goal

`POST /api/tracks/{id}/source {url}` gives an existing track a new YouTube video: the old audio and covers are deleted,
the track becomes `pending` with the new `youtube_id`, and a single-video import job downloads it. Id, metadata, likes,
history and playlist entries stay.

## Background

- SPEC §3.7, §2 (any user may do it), appendix B (tracks table, new row), appendix C (`same_source`, `source_in_use`),
  decision 27.
- Order of checks:
  1. Track missing → 404 `track_not_found`.
  2. Status `downloading`/`processing` → 409 `track_busy`.
  3. `parse_youtube_url(url)` (`UrlError` → 400 with its code); `needs_choice` → its `video_id`; `playlist` → 400
     `unsupported_url`.
  4. Same id as `track.youtube_id` → 400 `same_source`.
  5. Another track has that `youtube_id` → 409 `source_in_use` with `extra={"other_id": other.id}` (as `artist_exists`
     does).
  6. `get_video_info(downloader, cache, video_id)` (preview cache of `importer.py`); `DownloadError` → 422 with its
     code. Nothing is changed before this point.
- Then, in one transaction:
  - Other job items of this track: `queued` → `skipped` (refresh their jobs with `refresh_job`); `failed` →
    `track_id = None` (so a retry cannot re-download the old video). Items in other statuses stay.
  - Delete the old audio file (`track.file_path`) and both covers of the old `youtube_id` (as `delete_track` does).
  - Track: `youtube_id` = new id, `status="pending"`, `file_path`, `file_size`, `codec`, `bitrate`, `loudness_lufs`,
    `gain_db`, `error_code`, `error` = None, `has_cover=False`, `duration_s` = `info.duration_s`,
    `source_title=info.title`, `source_channel=info.channel`, `needs_metadata=False`. Title, artist, album, year stay.
  - `SpotifyTrackMatch` rows with the old `youtube_id` → new `youtube_id`, `updated_at=utcnow()`.
  - New `ImportJob(user_id=user.id, url=ref.canonical_url() for the video, type="video", title=track.title,
    status="queued", created_at=utcnow())` with one item (`position=0`, new `youtube_id`, `title=track.title`,
    `track_id`, `status="queued"`); `refresh_job`.
  - Commit; publish `track` (with the new `youtube_id` and status `pending`) and `job` (to the user); `worker.wake()`.
- Response: 200 `TrackOut` of the track (same helper as `PATCH /api/tracks/{id}`).
- The worker then downloads the new video into `audio/{new id[:2]}/{new id}.m4a` and makes new covers, because it uses
  `item.youtube_id`; no worker change is needed.

## Files

- `backend/src/betterspotify/api/tracks.py`: `SourceBody {url: str}`, `POST /{track_id}/source`
- `backend/tests/test_track_source.py` (new)

## Acceptance criteria

- [x] A `ready` track with an audio file and covers, a like, a history entry and two playlist entries; POST source with
      a known fake video → 200, `status: "pending"`, new `youtube_id`, same id/title/artist; old audio and cover files
      are gone; like, history and playlist entries are unchanged; a new `video` job with one `queued` item exists
- [x] After `worker.run_until_idle()` the track is `ready` with the new audio file and `has_cover: true`, and the title
      is still the old (possibly user-edited) one
- [x] Any logged-in user may do it (not only the importer)
- [x] `same_source` for the current video; 409 `source_in_use` with `other_id` when another track has the video; 409
      `track_busy` while `downloading`; 400 `unsupported_url` for a playlist link; 422 `video_unavailable` for an unknown
      video — in all these cases nothing changed
- [x] An old `queued` item of the track becomes `skipped` (its job refreshed); an old `failed` item gets
      `track_id: null`
- [x] A `SpotifyTrackMatch` pointing to the old video points to the new one afterwards
- [x] Events: `track` with the new `youtube_id` and `job`; worker woken
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not create a second track or delete the track; its id must stay.
- Do not change `worker.py` or `importer.py`.

## Report

- `backend/src/betterspotify/api/tracks.py`: added `SourceBody` and `POST /api/tracks/{track_id}/source` with the
  specified check order, old source cleanup, track reset, Spotify match update, new video job, events and worker wake.
- `backend/tests/test_track_source.py`: new tests covering replacement, worker download, permissions, conflict/error
  cases, old item handling, Spotify matches, events and worker wake.

Checks:
- `scripts/check.sh`: green (backend 531 passed, 1 deselected; frontend 278 passed; typecheck and build green)

Acceptance criteria:
- [x] Ready track replacement updates status/id, deletes old audio/covers, keeps id/title/artist/like/history/playlists
      and creates a new `video` job with one `queued` item.
- [x] After `worker.run_until_idle()` the track is `ready` with the new audio and covers, title unchanged.
- [x] Any logged-in user may replace the source.
- [x] `same_source`, `source_in_use` with `other_id`, `track_busy`, `unsupported_url` (playlist) and
      `video_unavailable` behave as specified and change nothing.
- [x] Old queued items become `skipped` with their jobs refreshed; old failed items get `track_id = None`; other
      statuses stay.
- [x] `SpotifyTrackMatch` rows move from the old video to the new one with an updated timestamp.
- [x] Events `track` (new youtube_id, status `pending`) and `job` are published and the worker is woken.
- [x] `scripts/check.sh` green.

Deviations/open questions: none.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 531 passed (1 deselected), frontend 278 passed, typecheck and build green

No findings. Acceptance criteria met and covered by tests in `backend/tests/test_track_source.py`; check order, transaction, cleanup, job/event behavior and error codes match §3.7 and appendices B/C.
