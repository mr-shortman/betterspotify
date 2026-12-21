# 083 SoundCloud single-track import

Status: open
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

- [ ] `parse_soundcloud_url("https://soundcloud.com/artist/slug")` returns the canonical track URL; `/sets/…` and
      non-SoundCloud hosts raise the right `UrlError`.
- [ ] Importing a SoundCloud link creates a track with `youtube_id` = the extractor id and `soundcloud_url` set; a
      second import of the same link reuses the track (duplicate check by `youtube_id`).
- [ ] The worker downloads SoundCloud tracks through `download_url` (fake downloader test).
- [ ] `TrackOut`/frontend `Track` expose `soundcloud_url`; the menu shows "Open on SoundCloud" for such tracks.
- [ ] Migration 0005 applies and downgrades; `scripts/check.sh` green.

## Check commands

```sh
scripts/check.sh
```

## Do not

- No SoundCloud playlists/sets, search, or "liked" import (single tracks only).
- No new dependencies.

## Report

(written by the implementer)

## Review

(written by the reviewer)
