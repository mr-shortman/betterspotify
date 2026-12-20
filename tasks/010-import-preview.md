# 010 Import preview endpoint

Status: done
Depends on: 004, 005, 006, 008, 009
Milestone: M1

## Goal

`POST /api/import/preview` takes a pasted link and returns what would be imported: video metadata (with the heuristic
applied), a playlist with its entries, or "needs a choice" for video+playlist links.

## Background

- SPEC §3.1, §3.2 and appendix B "Import" (preview response shapes, errors).
- The preview cache (SPEC §3.2): results are kept 10 minutes, key `("video", id)` → `VideoInfo` or
  `("playlist", id)` → `PlaylistInfo`. `POST /api/import` (task 011) reuses it.
- Playlist: call `downloader.playlist_info(id, limit=PLAYLIST_LIMIT + 1)`; `truncated = len(entries) > 500`; keep the
  first 500; `count = len(kept entries)`.
- `existing_track_id`: id of a `tracks` row with that `youtube_id` (any status), else null. For playlists use one query
  for all ids.
- Errors: `UrlError` → `AppError(400, err.code, ...)`; `DownloadError` → `AppError(422, err.code, err.detail)`.
- The downloader lives on `app.state.downloader` (a `YtDlpDownloader` created in `create_app`); tests replace it:
  `client.app.state.downloader = FakeDownloader()`. Endpoints get it through a dependency, never by importing it.

## Files

- `backend/src/betterspotify/importer.py` (new):
  ```python
  PLAYLIST_LIMIT = 500
  PREVIEW_TTL_S = 600

  class PreviewCache:
      def __init__(self, ttl_s: float = PREVIEW_TTL_S, clock: Callable[[], float] = time.monotonic) -> None: ...
      def get(self, key: tuple[str, str]) -> VideoInfo | PlaylistInfo | None: ...
      def put(self, key: tuple[str, str], value: VideoInfo | PlaylistInfo) -> None: ...

  def get_video_info(downloader: Downloader, cache: PreviewCache, video_id: str) -> VideoInfo: ...     # cache first
  def get_playlist_info(downloader: Downloader, cache: PreviewCache, playlist_id: str) -> PlaylistInfo: ...

  # Pydantic models (ApiModel) exactly as appendix B:
  class VideoPreviewOut, PlaylistPreviewEntryOut, PlaylistPreviewOut
  class NeedsChoiceOut(kind: Literal["needs_choice"], video_id, playlist_id)
  class VideoPreviewResponse(kind: Literal["video"], video: VideoPreviewOut)
  class PlaylistPreviewResponse(kind: Literal["playlist"], playlist: PlaylistPreviewOut)
  PreviewOut = NeedsChoiceOut | VideoPreviewResponse | PlaylistPreviewResponse

  def preview(db: Session, downloader: Downloader, cache: PreviewCache, url: str,
              mode: Literal["video", "playlist"] | None) -> PreviewOut: ...
  ```
  `VideoPreviewOut`: `title`, `artist`, `album`, `year` from `extract_metadata(info.raw)`; `source_title` = `info.title`;
  `source_channel` = `info.channel`; `thumbnail_url` = `info.thumbnail_url`.
- `backend/src/betterspotify/api/imports.py` (new): router prefix `/api/import`; dependencies
  `get_downloader(request) -> Downloader` and `get_preview_cache(request) -> PreviewCache` (from `app.state`);
  `POST /preview` with body `PreviewRequest(url: str, mode: Literal["video","playlist"] | None = None)`, auth required
- `backend/src/betterspotify/main.py`: in `create_app` set `app.state.downloader = YtDlpDownloader(settings)` and
  `app.state.preview_cache = PreviewCache()`
- `backend/tests/test_import_preview.py` (new), using `FakeDownloader` and `fake_video`

## Acceptance criteria

- [x] Video link → `{"kind": "video", "video": {...}}` with `title` `Fake Song`, `artist` `Fake Artist`,
      `source_channel` `FakeArtistVEVO`, `existing_track_id` null
- [x] Same request again → answered from the cache (`FakeDownloader.calls` has one `video_info` call); after the TTL
      (fake clock) the downloader is called again
- [x] `watch?v=…&list=PL…` without mode → `needs_choice` with both IDs and no downloader call; with `mode: "playlist"` →
      playlist preview; with `mode: "video"` → video preview
- [x] Playlist with 3 entries, one titled `[Private video]` → `count` 3, that entry `available: false`, `truncated: false`
- [x] Playlist with 501 entries → 500 entries, `truncated: true`
- [x] A video that already exists as a track → `existing_track_id` is its id
- [x] `hello` → 400 `invalid_url`; `https://vimeo.com/1` → 400 `unsupported_url`; fake raising
      `DownloadError("video_private", ...)` → 422 `video_private`
- [x] Without login → 401
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not download anything in the preview.
- Do not create tracks or jobs here (task 011).

## Report

**Changed files**

- `backend/src/betterspotify/importer.py` (new): `PreviewCache` (10-minute TTL, injectable clock), cache-first
  `get_video_info`/`get_playlist_info` (playlist fetched with `PLAYLIST_LIMIT + 1` so truncation is detectable), the
  appendix B preview models, and `preview()` which parses/resolves the URL, fetches metadata and maps
  `UrlError`→400 / `DownloadError`→422.
- `backend/src/betterspotify/api/imports.py` (new): `/api/import` router with `get_downloader`/`get_preview_cache`
  dependencies (read from `app.state` per request) and auth-required `POST /preview`.
- `backend/src/betterspotify/main.py`: `create_app` now sets `app.state.downloader = YtDlpDownloader(settings)` and
  `app.state.preview_cache = PreviewCache()`.
- `backend/tests/test_import_preview.py` (new): 16 tests for every acceptance criterion, using `FakeDownloader` and
  `fake_video` (no network); local `app_for` helper follows the `cast(FastAPI, client.app)` pattern from test_models.

**Check commands**

- `scripts/check.sh`: green — backend ruff format/check/mypy clean, 181 pytest passed (1 network test deselected);
  frontend typecheck, 5 tests passed, build OK.

**Acceptance criteria** — all met:

- Video link → `video` preview with `Fake Song` / `Fake Artist` / `FakeArtistVEVO`, `existing_track_id` null →
  `test_video_preview_returns_metadata_and_no_existing_track`.
- Second request served from cache (one `video_info` call); downloader called again after the TTL with a fake clock →
  `test_preview_is_cached_and_expires_after_ttl`.
- `watch?v=…&list=PL…` without mode → `needs_choice` with both IDs and no downloader call; `mode: "playlist"` → playlist
  preview; `mode: "video"` → video preview → `test_watch_with_list_without_mode_needs_choice`,
  `test_watch_with_list_mode_playlist`, `test_watch_with_list_mode_video`.
- Playlist with 3 entries incl. `[Private video]` → `count` 3, that entry `available: false`, `truncated: false` →
  `test_playlist_preview_marks_private_entry_unavailable`.
- Playlist with 501 entries → 500 kept, `truncated: true` → `test_playlist_preview_truncates_over_limit`; the extra
  fetch slot is asserted by `test_get_playlist_info_requests_one_extra_entry` (`limit == 501`).
- Existing track → `existing_track_id` is its id, for any status → `test_existing_track_id_for_any_status`
  (pending/ready/failed) and `test_playlist_entries_get_existing_track_id` (playlist ids via one query).
- `hello` → 400 `invalid_url`; `https://vimeo.com/1` → 400 `unsupported_url`; `DownloadError("video_private", …)` → 422
  `video_private` → `test_invalid_url_returns_400`, `test_unsupported_url_returns_400`,
  `test_download_error_returns_422_with_code`.
- Without login → 401 → `test_preview_requires_login`.
- `scripts/check.sh` green → see above.

**Deviations and open questions**

- The error mapping (`UrlError`→`AppError(400, code, message)`, `DownloadError`→`AppError(422, code, detail)`) lives in
  `preview()` in `importer.py` rather than in the endpoint, keeping the router thin; the task did not fix a location.
- `get_playlist_info` caches the fetched `PlaylistInfo` (up to 501 entries); the "keep the first 500" and `truncated`
  decision is made in `_playlist_preview`, so the flag survives the cache. Task 011/029 reuses the cache and trims to
  500 entries itself.
- `cast(str, ref.video_id / ref.playlist_id)` is used where `parse_youtube_url`/`resolve_mode` guarantee a non-`None` id
  for the resolved kind (mypy does not narrow the `YoutubeRef` dataclass fields).

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 181 passed (1 network deselected), frontend 5 passed

No findings. All acceptance criteria are met and covered by tests; response models, error mappings and cache TTL match
appendix B and the task. The cached playlist keeps the fetched 501 entries and the preview trims to 500 while deriving
`truncated`, which is consistent with the task and leaves trimming to the later import task as documented.
