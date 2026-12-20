# 008 Downloader: yt-dlp wrapper, error codes, fake for tests

Status: done
Depends on: 007
Milestone: M1

## Goal

All YouTube access goes through one `Downloader` protocol: metadata of a video, flat metadata of a playlist, and the
audio download with progress. yt-dlp errors become the error codes of SPEC appendix C. Tests use a fake implementation
that never touches the network.

## Background

- SPEC §3.3 (format, cookies, playlist availability rules) and §3.5; appendix C (download codes).
- yt-dlp options for `video_info`/`download`: `quiet`, `no_warnings`, `noplaylist: True`, `format:
  "bestaudio[ext=m4a]/bestaudio/best"`, `outtmpl: str(work_dir / "%(id)s.%(ext)s")`, `writethumbnail: True` (download
  only), `progress_hooks`, `cookiefile` only if `settings.cookies_path` exists **at call time**. For `playlist_info`:
  `extract_flat: "in_playlist"`, `playlistend: limit`, `quiet`, `no_warnings`, cookies as above.
- `video_info` refuses live content: `info["is_live"]` true or `info.get("live_status") in ("is_live", "is_upcoming")` →
  `DownloadError("live_stream", ...)`.
- Flat playlist entry availability: unavailable if title is `[Private video]` or `[Deleted video]`, or `availability` in
  `{"private", "premium_only", "subscriber_only", "needs_auth"}`.
- `classify_error(message)`, lowercase substring checks in this order (first hit wins):
  1. `private video` → `video_private`
  2. `confirm your age`, `age-restricted`, `age restricted`, `inappropriate for some users` → `age_restricted`
  3. `not a bot`, `confirm you’re not a bot` → `bot_detected`
  4. `members-only`, `members only`, `join this channel` → `members_only`
  5. `not available in your country`, `blocked it in your country`, `geo restrict`, `geo-restrict` → `geo_blocked`
  6. `live event will begin`, `premieres in`, `is live` → `live_stream`
  7. `video unavailable`, `has been removed`, `does not exist`, `copyright`, `no longer available`, `account associated`,
     `this video is unavailable` → `video_unavailable`
  8. `unable to download webpage`, `timed out`, `connection reset`, `temporary failure in name resolution`,
     `network is unreachable`, `http error 5`, `remote end closed`, `ssl` → `network_error`
  9. anything else → `unknown_error`
- Progress hook: for `status == "downloading"`: `downloaded_bytes / (total_bytes or total_bytes_estimate)` capped at 1.0;
  missing totals → no callback.

## Files

- `backend/src/betterspotify/downloader.py` (new):
  ```python
  DOWNLOAD_ERROR_CODES: tuple[str, ...]          # the 10 codes of appendix C, download section
  TRANSIENT_CODES = frozenset({"network_error", "unknown_error"})

  class DownloadError(Exception):
      def __init__(self, code: str, detail: str) -> None: ...   # .code, .detail

  @dataclass(frozen=True)
  class VideoInfo:
      youtube_id: str
      title: str
      channel: str
      duration_s: int | None
      thumbnail_url: str | None
      raw: dict[str, Any]                          # full info dict, input for metadata.extract_metadata

  @dataclass(frozen=True)
  class PlaylistEntry:
      youtube_id: str
      title: str
      duration_s: int | None
      available: bool
      raw: dict[str, Any]

  @dataclass(frozen=True)
  class PlaylistInfo:
      playlist_id: str
      title: str
      channel: str
      entries: list[PlaylistEntry]

  @dataclass(frozen=True)
  class DownloadResult:
      audio_path: Path
      thumbnail_path: Path | None
      info: VideoInfo

  ProgressCallback = Callable[[float], None]

  class Downloader(Protocol):
      def video_info(self, video_id: str) -> VideoInfo: ...
      def playlist_info(self, playlist_id: str, limit: int = 500) -> PlaylistInfo: ...
      def download(self, video_id: str, work_dir: Path, progress: ProgressCallback) -> DownloadResult: ...

  def classify_error(message: str) -> str: ...
  def ytdlp_version() -> str: ...                  # yt_dlp.version.__version__

  class YtDlpDownloader:
      def __init__(self, settings: Settings) -> None: ...
      def build_options(self, *, work_dir: Path | None = None, progress: ProgressCallback | None = None,
                        flat_playlist_limit: int | None = None) -> dict[str, Any]: ...
      # + the three protocol methods; yt_dlp.utils.DownloadError/ExtractorError → DownloadError(classify_error(msg), msg)
  ```
  `download` finds the thumbnail as the first existing `work_dir / f"{video_id}.{ext}"` for ext in
  `("jpg", "jpeg", "webp", "png")` and the audio as the file yt-dlp reports (`info["requested_downloads"][0]["filepath"]`,
  fallback: the non-image file `work_dir/{video_id}.*`).
- `backend/tests/fakes.py` (new):
  ```python
  def fake_video(youtube_id: str, title: str = "Fake Artist - Fake Song (Official Video)", channel: str = "FakeArtistVEVO",
                 duration_s: int = 3, **raw: Any) -> VideoInfo: ...   # raw = {"id", "title", "channel", "duration"} | raw

  class FakeDownloader:
      def __init__(self, delay_s: float = 0.0) -> None: ...
      videos: dict[str, VideoInfo | DownloadError]
      playlists: dict[str, PlaylistInfo | DownloadError]
      download_errors: dict[str, list[DownloadError]]   # raised one per download call, in order, before succeeding
      audio_codec: dict[str, str]                        # per video id, default "aac"; "flac" for the transcode path
      no_thumbnail: set[str]                             # video ids for which download() writes no image
      calls: list[tuple[str, str]]                       # ("video_info"|"playlist_info"|"download", id)
      max_concurrent: int                                # highest number of parallel download() calls seen (thread-safe)
  ```
  `download` sleeps `delay_s`, writes a 3 s tone (`media_helpers.make_tone`) as `{id}.m4a` (or `.flac`) and a 640×360
  image `{id}.jpg` into `work_dir` (not for ids in `no_thumbnail`), calls `progress(0.5)` and `progress(1.0)`. Unknown id → `DownloadError("video_unavailable", ...)`.
- `backend/tests/test_downloader.py` (new): classify table, fake behavior, `build_options`, and one
  `@pytest.mark.network` test that fetches `video_info("jNQXAC9IVRw")` (not run by default)

## Acceptance criteria

- [x] `classify_error` maps these real yt-dlp messages:
  - `ERROR: [youtube] abc: Private video. Sign in if you've been granted access to this video` → `video_private`
  - `ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users.` → `age_restricted`
  - `ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies-from-browser` → `bot_detected`
  - `ERROR: [youtube] abc: Join this channel to get access to members-only content` → `members_only`
  - `ERROR: [youtube] abc: The uploader has not made this video available in your country` → `geo_blocked`
  - `ERROR: [youtube] abc: This live event will begin in 3 hours.` → `live_stream`
  - `ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader` → `video_unavailable`
  - `ERROR: [youtube] abc: Unable to download webpage: <urlopen error [Errno -3] Temporary failure in name resolution>` → `network_error`
  - `ERROR: something new` → `unknown_error`
- [x] `build_options()` contains `cookiefile` only when `cookies.txt` exists in `data_dir`; with `flat_playlist_limit=500`
      it has `extract_flat == "in_playlist"` and `playlistend == 500`; with `work_dir` it has `outtmpl` inside `work_dir`
- [x] `FakeDownloader.download` produces a playable AAC file (`media.probe_audio` codec `aac`, 3 s) and a thumbnail,
      reports progress 0.5 and 1.0, and raises the queued `download_errors` first
- [x] `FakeDownloader(delay_s=0.2)` called from 3 threads at once records `max_concurrent == 3`
- [x] `uv run pytest` does not run the network test; `uv run pytest -m network` would (do not run it)
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not call yt-dlp as a subprocess; use `yt_dlp.YoutubeDL`.
- No network in default tests.
- Do not transcode or create covers here (that is `media.py`, used by the worker).

## Report

(written by the implementer)

### Changed files

- `backend/src/betterspotify/downloader.py` (new): `Downloader` protocol with `VideoInfo`, `PlaylistEntry`,
  `PlaylistInfo`, `DownloadResult`, `DownloadError`, `classify_error`, `ytdlp_version` and `YtDlpDownloader`
  (yt-dlp as a library; `build_options`, live refusal, flat-entry availability, thumbnail/audio lookup).
- `backend/tests/fakes.py` (new): `fake_video` and `FakeDownloader` — in-memory downloader with ffmpeg test media,
  call recording, queued download errors, codec/thumbnail control and thread-safe `max_concurrent` tracking.
- `backend/tests/test_downloader.py` (new): classify table (the 9 acceptance messages plus extras and a
  first-match-wins test), fake behavior, `build_options`, version, and one `@pytest.mark.network` test.

### Check commands

- `scripts/check.sh`: green — backend ruff format/check and mypy clean, backend 159 passed (1 deselected),
  frontend typecheck, 5 tests passed, build ok.
- `cd backend && uv run pytest -q`: 159 passed, 1 deselected (the network test).
- `uv run pytest -m network --collect-only`: collects the network test without running it (not run, per the task).

### Acceptance criteria

All six met (checked above). The classify table, `build_options` cases, fake download/progress/queued errors and
the 3-thread `max_concurrent == 3` case are direct test cases in `tests/test_downloader.py`.

### Deviations and open questions

1. **Geo substring.** The task lists `not available in your country`, but the acceptance message
   "The uploader has not made this video available in your country" does not contain that contiguous substring
   ("not made this video available"). I used the broader `available in your country` instead, which covers the
   task's substring and the acceptance message (verified: no other acceptance message contains "country").
2. **Fake `download` for unknown ids.** "Unknown id → `DownloadError("video_unavailable", ...)`" is read as
   applying to `download` as well: ids not registered in `videos` raise `video_unavailable`, and
   `DownloadResult.info` is the registered `VideoInfo`. Queued `download_errors` are raised before that check.
3. `YtDlpDownloader.download` creates `work_dir` when missing (yt-dlp needs the outtmpl directory).
4. If yt-dlp succeeds but leaves no audio file, `_find_audio` raises `DownloadError("unknown_error", ...)`
   (transient); the task does not name a code for this case.
5. The curly apostrophe in `confirm you’s not a bot` is written as a `\u2019` escape to avoid ruff RUF001.

No open questions.

### Rework 1 (Qwen)

- Changed files: `backend/src/betterspotify/downloader.py` (bot-check substring corrected to
  `confirm you\u2019re not a bot`), `backend/tests/test_downloader.py` (test case now uses the exact acceptance
  message with `you’re`), and this task file (finding checked off, status `in review`).
- Check commands: `scripts/check.sh` green — backend ruff format/check and mypy clean, backend 159 passed
  (1 deselected, the network test), frontend typecheck, 5 tests passed, build ok. Verified that the new pattern is
  present in `_ERROR_PATTERNS` and matches the acceptance message.

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 159 passed (1 deselected), frontend 5 passed, build ok
- [x] `backend/src/betterspotify/downloader.py:41` `_ERROR_PATTERNS` / `backend/tests/test_downloader.py:66`: the bot-check substring is misspelled `confirm you\u2019s not a bot` (with `s` instead of `re`), and the test message repeats the typo instead of the acceptance message `Sign in to confirm you’re not a bot. Use --cookies-from-browser`. Expected: pattern `confirm you\u2019re not a bot`, and the test case uses the exact acceptance message. The current classification happens to match through `not a bot`, but the specified substring is missing from the implementation. Fix both occurrences. — Fixed: the pattern is now `confirm you\u2019re not a bot` and the test case uses the exact acceptance message.

### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 159 passed (1 deselected), frontend 5 passed, build ok
No findings. Round 1 finding verified fixed (pattern and test message use `you’re`). All acceptance criteria met: classify table, `build_options` cookies/playlist/work_dir, `FakeDownloader` AAC/thumbnail/progress/queued errors, 3-thread `max_concurrent == 3`, network test deselected by default. The `geo_blocked` pattern `available in your country` is a justified broadening to match the acceptance message; deviation documented in the report.
