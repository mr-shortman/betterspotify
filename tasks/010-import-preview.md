# 010 Import preview endpoint

Status: open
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

- [ ] Video link → `{"kind": "video", "video": {...}}` with `title` `Fake Song`, `artist` `Fake Artist`,
      `source_channel` `FakeArtistVEVO`, `existing_track_id` null
- [ ] Same request again → answered from the cache (`FakeDownloader.calls` has one `video_info` call); after the TTL
      (fake clock) the downloader is called again
- [ ] `watch?v=…&list=PL…` without mode → `needs_choice` with both IDs and no downloader call; with `mode: "playlist"` →
      playlist preview; with `mode: "video"` → video preview
- [ ] Playlist with 3 entries, one titled `[Private video]` → `count` 3, that entry `available: false`, `truncated: false`
- [ ] Playlist with 501 entries → 500 entries, `truncated: true`
- [ ] A video that already exists as a track → `existing_track_id` is its id
- [ ] `hello` → 400 `invalid_url`; `https://vimeo.com/1` → 400 `unsupported_url`; fake raising
      `DownloadError("video_private", ...)` → 422 `video_private`
- [ ] Without login → 401
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not download anything in the preview.
- Do not create tracks or jobs here (task 011).

## Report

(written by the implementer)

## Review

(written by the reviewer)
