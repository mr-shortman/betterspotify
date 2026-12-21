# 083 SoundCloud single-track import

Status: done
Depends on: 081
Milestone: M6

## Goal

A single SoundCloud track link can be imported like a YouTube video: preview → confirm → download → playable track in
the shared library, stored and streamed the same way.

## Background

yt-dlp already supports SoundCloud, so the download pipeline can be reused; only the URL parsing, the source identity
and the URL plumbing through preview/download are missing. Scope is single tracks only.

Decisions:

- **Parser** (`backend/src/betterspotify/soundcloud.py`, new): `parse_soundcloud_url(text) -> SoundcloudRef` with
  `SoundcloudRef(kind="track", url: str)`; accept `soundcloud.com/<artist>/<slug>` (scheme/`www.` optional, query
  ignored). Playlists/sets (`/sets/`) and other hosts → `UrlError` (`unsupported_url`/`invalid_url`).
- **Identity**: `tracks.youtube_id` stays the generic source key and stores the yt-dlp extractor `id` (the SoundCloud
  track id), so duplicate detection, audio/cover paths and the stream URL keep working. A new nullable
  `tracks.soundcloud_url` stores the canonical URL to distinguish SoundCloud tracks in the UI ("open on SoundCloud"
  instead of YouTube).
- **Migration `0005`**: add `tracks.soundcloud_url text null` (indexed).
- **Downloader**: add `fetch_video_info(url: str) -> VideoInfo` and `download_url(url: str, work_dir, progress) ->
  DownloadResult` to the `Downloader` protocol and `YtDlpDownloader` (call `_extract(url, ...)` directly; the existing
  `preview(video_id)`/`download(video_id)` keep building the YouTube URL).
- **Importer/worker**: `preview()` and the single-video create/confirm path branch on SoundCloud vs YouTube. For
  SoundCloud: metadata via `fetch_video_info(url)`, duplicate check by `youtube_id`, create the track with
  `youtube_id=info.youtube_id` and `soundcloud_url=url`; the worker downloads via `download_url(track.soundcloud_url)`
  when the track has a `soundcloud_url`, else `download(track.youtube_id)`.
- **UI**: in the track context menu (`frontend/src/tracks/TrackMenu.tsx`), show "Open on SoundCloud" instead of "Open
  on YouTube" when `track.soundcloud_url` is set (the Track type gains `soundcloud_url: string | null`).

## Files

- `backend/src/betterspotify/soundcloud.py` (new), `models.py`, `migrations/versions/0005_soundcloud.py` (new),
  `downloader.py`, `importer.py`, `worker.py`, `schemas.py` (`TrackOut.soundcloud_url`).
- `frontend/src/lib/types.ts`, `frontend/src/tracks/TrackMenu.tsx`.
- Tests: `backend/tests/test_soundcloud.py` (parser), `test_import_preview.py`/`test_import_jobs.py` (fake downloader
  end-to-end), frontend menu test.

## Acceptance criteria

- [x] `parse_soundcloud_url("https://soundcloud.com/artist/slug")` returns the canonical track URL; `/sets/…` and
      non-SoundCloud hosts raise the right `UrlError`.
- [x] Importing a SoundCloud link creates a track with `youtube_id` = the extractor id and `soundcloud_url` set; a
      second import of the same link reuses the track (duplicate check by `youtube_id`).
- [x] The worker downloads SoundCloud tracks through `download_url` (fake downloader test).
- [x] `TrackOut`/frontend `Track` expose `soundcloud_url`; the menu shows "Open on SoundCloud" for such tracks.
- [x] Migration 0005 applies and downgrades; `scripts/check.sh` green.

## Check commands

```sh
scripts/check.sh
```

## Do not

- No SoundCloud playlists/sets, search, or "liked" import (single tracks only).
- No new dependencies.

## Report

- `backend/src/betterspotify/soundcloud.py`: new SoundCloud track URL parser returning `SoundcloudRef(kind="track", url=...)`, rejecting `/sets/`, non-track paths and other hosts with `UrlError`.
- `backend/src/betterspotify/migrations/versions/0005_soundcloud.py`: new migration adding and dropping the indexed nullable `tracks.soundcloud_url`.
- `backend/src/betterspotify/models.py`: `Track` gains nullable `soundcloud_url` and its index.
- `backend/src/betterspotify/downloader.py`: `Downloader` protocol and `YtDlpDownloader` gain `fetch_video_info(url)` and `download_url(url, work_dir, progress)`.
- `backend/src/betterspotify/importer.py`: preview/create branch on SoundCloud vs YouTube, cache SoundCloud metadata by URL, create tracks with extractor id and canonical `soundcloud_url`, duplicate check by `youtube_id`.
- `backend/src/betterspotify/worker.py`: downloads SoundCloud tracks via `download_url(track.soundcloud_url)` and other tracks via `download(item.youtube_id)`.
- `backend/src/betterspotify/schemas.py`: `TrackOut` exposes `soundcloud_url`.
- `backend/tests/fakes.py`: `FakeDownloader` implements `fetch_video_info`/`download_url` with URL metadata and download recording.
- `backend/tests/test_soundcloud.py`: parser tests for canonical URLs, query/trailing slash handling, `/sets/` and invalid hosts.
- `backend/tests/test_import_preview.py`, `backend/tests/test_import_jobs.py`: SoundCloud preview, existing-track lookup, invalid sets/mode, track creation/reuse, `TrackOut.soundcloud_url` and worker `download_url` tests.
- `backend/tests/test_models.py`, `backend/tests/test_api_tokens.py`: updated head-version assertions to `0005`; added migration `0005` upgrade/downgrade test.
- `frontend/src/lib/types.ts`: `Track` gains `soundcloud_url: string | null`.
- `frontend/src/tracks/TrackMenu.tsx`: shows "Open on SoundCloud"/"Auf SoundCloud öffnen" and opens the SoundCloud URL for SoundCloud tracks.
- `frontend/src/tracks/TrackMenu.test.tsx` and other frontend test fixture builders: added the new required `soundcloud_url: null` field; menu test for SoundCloud.
- `tasks/083-soundcloud-import.md`: task status/report/checklist updated.

Check commands:
- `scripts/check.sh`: green, backend 582 passed (1 network test deselected), frontend 432 passed, build green.

Acceptance criteria:
- `parse_soundcloud_url("https://soundcloud.com/artist/slug")` returns canonical track URL; `/sets/` and non-SoundCloud hosts raise right `UrlError`: met (tested in `test_soundcloud.py`).
- Importing SoundCloud link creates track with `youtube_id` = extractor id and `soundcloud_url` set; second import reuses track by `youtube_id`: met (tested in `test_import_jobs.py`).
- Worker downloads SoundCloud tracks through `download_url`: met (`test_soundcloud_worker_downloads_via_download_url` in `test_import_jobs.py`).
- `TrackOut`/frontend `Track` expose `soundcloud_url`; menu shows "Open on SoundCloud": met (`test_import_jobs.py`, `TrackMenu.test.tsx`).
- Migration 0005 applies and downgrades; `scripts/check.sh` green: met (`test_migration_0005_adds_and_drops_soundcloud_url`, full check green).

Deviations / notes:
- Extended shared `backend/tests/fakes.py` because adding methods to the `Downloader` protocol requires `FakeDownloader` to implement them; added URL-keyed metadata/download support for SoundCloud tests.
- Updated frontend Track fixture builders with `soundcloud_url: null` because the new `Track` field is required.
- Updated existing migration head-version assertions to `0005` and added the 0005 migration test, which are outside the task's listed files but required for `scripts/check.sh` green.
- SoundCloud URLs intentionally accept an optional `m.` subdomain like the YouTube parser; playlists/sets and non-track paths are rejected with `unsupported_url`. No frontend paste-link detection or replace-source support for SoundCloud was added (out of task scope).

Rework 1:
- Changed `backend/src/betterspotify/api/tracks.py` to clear `track.soundcloud_url` when replacing a track's source, and added the end-to-end test `test_replacing_soundcloud_source_with_youtube_clears_soundcloud_url` in `backend/tests/test_import_jobs.py`.
- `scripts/check.sh`: green (backend 612 passed, 1 deselected; frontend 447 passed; build green).

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 582 passed (1 deselected), frontend 432 passed, build green
- [x] `backend/src/betterspotify/api/tracks.py:373` `replace_track_source`: replacing the source of an imported SoundCloud
  track with a YouTube URL updates `track.youtube_id` but leaves `track.soundcloud_url` set. The worker (`worker.py:200`)
  then calls `download_url(track.soundcloud_url, ...)` and downloads the old SoundCloud audio under the new YouTube id
  instead of the new YouTube video. Expected: replacing a track's source clears `soundcloud_url` (`track.soundcloud_url =
  None`), while replacing with a SoundCloud URL remains unsupported. Add a test: import a SoundCloud track, POST
  `/api/tracks/{id}/source` with a YouTube video URL, assert the response/track has `soundcloud_url is None` and the
  worker calls `download(youtube_id)` (not `download_url`) and marks the track ready. Fixed by clearing
  `track.soundcloud_url` in `replace_track_source` and adding `test_replacing_soundcloud_source_with_youtube_clears_soundcloud_url`
  in `backend/tests/test_import_jobs.py`.

### Round 2 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 612 passed (1 deselected), frontend 447 passed, build green
No findings. Round 1 finding verified fixed in `api/tracks.py` and covered by `test_replacing_soundcloud_source_with_youtube_clears_soundcloud_url`.
