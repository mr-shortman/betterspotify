# 051 Downloader: YouTube search for the Spotify matcher

Status: done
Depends on: 049
Milestone: M4

## Goal

`Downloader.search(query, limit)` returns up to `limit` YouTube videos for a text query (flat yt-dlp search, one
request), paced by `SEARCH_PAUSE_S`. The fake downloader supports it for tests.

## Background

- SPEC §3.6 "Matching" (`ytsearch8:`, pacing), §8 `SEARCH_PAUSE_S`, decision 24.
- yt-dlp: `extract_info(f"ytsearch{limit}:{query}", download=False)` with `extract_flat: "in_playlist"` returns a
  playlist whose `entries` look like this (real, 2026-12-21):

  ```python
  {"_type": "url", "ie_key": "Youtube", "id": "oJL-lCzEXgI", "url": "https://www.youtube.com/watch?v=oJL-lCzEXgI",
   "title": "Duran Duran - Hungry like the Wolf (Official Music Video)", "duration": 223, "channel": "Duran Duran",
   "uploader": "Duran Duran", "channel_id": "UC3Pb3fztIUVLCisYZgygcjg", "channel_is_verified": True,
   "live_status": None, "view_count": 59596484,
   "thumbnails": [{"url": "https://i.ytimg.com/vi/oJL-lCzEXgI/hq720.jpg?…", "height": 202, "width": 360}, …]}
  ```

- Mapping per entry, in order: skip entries that are not dicts, whose `id` is not a video id (11 characters
  `[A-Za-z0-9_-]`, reuse `VIDEO_ID_RE` from `youtube_url`) or whose `live_status` is `is_live`/`is_upcoming`. Result:
  `VideoInfo(youtube_id=id, title, channel=channel or uploader or "", duration_s=_optional_int(duration),
  thumbnail_url=<url of the last thumbnail that has one, else None>, raw=dict(entry))`. At most `limit` results.
- Options: `build_options(search=True)` → the base options plus `extract_flat: "in_playlist"` (no `playlistend`, no
  download options); `cookiefile` as for every call. Errors go through `_extract` (codes of appendix C).
- Pacing: a second `DownloadPacer(settings.search_pause_s)` in `YtDlpDownloader`, `wait()` before each search. Searches
  and downloads have separate pacers.
- `tests/fakes.py` was created by task 008; this task must extend `FakeDownloader`, because the `Downloader` protocol
  gets a new method and every fake must implement it (state this in the report).

## Files

- `backend/src/betterspotify/config.py`: `search_pause_s: float = 3` (env `SEARCH_PAUSE_S`, comment like
  `download_pause_s`)
- `backend/src/betterspotify/downloader.py`: `Downloader.search(self, query: str, limit: int = 8) -> list[VideoInfo]`;
  `YtDlpDownloader.search`, `build_options(..., search: bool = False)`, `self._search_pacer`
- `backend/tests/fakes.py`: `FakeDownloader.searches: dict[str, list[VideoInfo] | DownloadError]` (key = query),
  `search()` records `("search", query)` in `calls`, raises a stored error, returns `[:limit]` of the stored list, and
  returns `[]` for an unknown query
- `backend/tests/test_downloader.py`: new cases (monkeypatch `yt_dlp.YoutubeDL` as the existing tests do)

## Acceptance criteria

- [x] `YtDlpDownloader.search("Duran Duran - Hungry Like the Wolf", 8)` calls yt-dlp with the URL
      `ytsearch8:Duran Duran - Hungry Like the Wolf` and options with `extract_flat == "in_playlist"`, without `format`
- [x] Entries: a valid one, one with `live_status: "is_live"`, one with id `UCxxxx` (channel), one without id → only
      the valid one is returned, with title, channel, duration and the last thumbnail URL
- [x] `uploader` is used when `channel` is missing
- [x] A yt-dlp error containing `"confirm you’re not a bot"` raises `DownloadError("bot_detected", …)`
- [x] With `search_pause_s = 5` and a fake clock/sleep, two searches sleep once between them (the pacer is used)
- [x] `FakeDownloader.search` returns stored results limited to `limit` and records the call
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not search YouTube Music (`music.youtube.com/search`): its flat results have no duration and no channel.
- No network in tests.
- Do not use `search` anywhere else in this task (the matcher comes in task 054).

## Report

- `backend/src/betterspotify/config.py`: added `search_pause_s: float = 3` (`SEARCH_PAUSE_S`).
- `backend/src/betterspotify/downloader.py`: added `Downloader.search`, `YtDlpDownloader.search` with its own
  `_search_pacer`, `build_options(search=True)` (`extract_flat: "in_playlist"`, no download options), entry filtering
  (video id, live status) and field mapping (channel/uploader, optional duration, last thumbnail with a URL).
- `backend/tests/fakes.py`: extended `FakeDownloader` with `searches`, `search()` recording the call, raising stored
  errors, limiting results and returning `[]` for unknown queries. This was required because the `Downloader` protocol
  gained a method and every fake must implement it.
- `backend/tests/test_downloader.py`: tests for search URL/options, entry filtering and mapping, uploader fallback,
  `bot_detected`, search pacer, and `FakeDownloader.search`.

Checks:
- `scripts/check.sh`: green, backend 481 passed (1 deselected network), frontend 278 passed.

Acceptance criteria: all met (checked above); no deviations or open questions.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 481 passed (1 deselected network), frontend 278 passed
No findings. All acceptance criteria met and covered by tests.
