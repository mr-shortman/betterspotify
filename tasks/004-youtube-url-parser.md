# 004 Parse and normalize YouTube links

Status: done
Depends on: –
Milestone: M1

## Goal

A pure function turns pasted text into a video ID, a playlist ID or "needs a choice", and refuses everything else with
`invalid_url` or `unsupported_url`. Import preview, import and search use it.

## Background

SPEC §3.1 lists the supported forms and rules. Additional decisions:
- Allowed hosts (after lowercasing and removing a leading `www.` or `m.`): `youtube.com`, `music.youtube.com`, `youtu.be`,
  `youtube-nocookie.com`.
- Video paths: `/watch?v=ID`, `/shorts/ID`, `/live/ID`, `/embed/ID`, and `youtu.be/ID`. Playlist path: `/playlist?list=ID`.
- Video ID regex `^[A-Za-z0-9_-]{11}$`, playlist ID regex `^[A-Za-z0-9_-]{10,64}$`.
- A `list` parameter on a video URL that starts with `RD` (mix) or is not a valid playlist ID (e.g. `WL`, `LL`) is
  ignored → plain video. `/playlist?list=RD…` → `unsupported_url`.
- `invalid_url`: empty text, text containing whitespace after stripping, or a host without a dot.
  `unsupported_url`: a well-formed URL that is not one of the supported forms (other host, channel, `@handle`, `watch`
  without valid `v`).
- Input without scheme gets `https://` prepended before parsing.

## Files

- `backend/src/betterspotify/youtube_url.py` (new):
  ```python
  Kind = Literal["video", "playlist", "needs_choice"]

  @dataclass(frozen=True)
  class YoutubeRef:
      kind: Kind
      video_id: str | None
      playlist_id: str | None
      def canonical_url(self) -> str: ...
      # video: https://www.youtube.com/watch?v=ID
      # playlist: https://www.youtube.com/playlist?list=ID
      # needs_choice: https://www.youtube.com/watch?v=VID&list=PID

  class UrlError(Exception):
      def __init__(self, code: Literal["invalid_url", "unsupported_url"], message: str) -> None: ...
      code: str

  def parse_youtube_url(text: str) -> YoutubeRef: ...
  def resolve_mode(ref: YoutubeRef, mode: Literal["video", "playlist"] | None) -> YoutubeRef: ...
  def split_lines(text: str) -> list[str]: ...   # strip each line, drop empty ones, drop duplicates, keep order
  ```
  `resolve_mode`: `mode=None` → `ref` unchanged; `needs_choice` + `"video"` → video ref; `needs_choice` + `"playlist"` →
  playlist ref (video_id None); video + `"playlist"` or playlist + `"video"` → `UrlError("unsupported_url")`;
  same kind → unchanged.
- `backend/tests/test_youtube_url.py` (new): one parametrized test with every row below

## Acceptance criteria

- [x] These inputs give (kind, video_id, playlist_id):

  | Input | Result |
  |---|---|
  | `https://www.youtube.com/watch?v=dQw4w9WgXcQ` | video, dQw4w9WgXcQ, None |
  | `youtube.com/watch?v=dQw4w9WgXcQ&t=42s` | video |
  | `https://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=share` | video |
  | `https://youtu.be/dQw4w9WgXcQ?si=abc` | video |
  | `https://music.youtube.com/watch?v=dQw4w9WgXcQ` | video |
  | `https://www.youtube.com/shorts/dQw4w9WgXcQ` | video |
  | `https://www.youtube.com/live/dQw4w9WgXcQ?feature=x` | video |
  | `https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ` | video |
  | `https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG&index=3` | needs_choice, both IDs |
  | `https://youtu.be/dQw4w9WgXcQ?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG` | needs_choice |
  | `https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ` | video (mix ignored) |
  | `https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=WL` | video |
  | `https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG` | playlist, None, PLx0… |
  | `https://music.youtube.com/playlist?list=OLAK5uy_kB1m2u3qG8pE2tM6zY5aZ9dQn1L1ZrX0` | playlist |
  | `https://www.youtube.com/playlist?list=RDCLAK5uy_x` | UrlError unsupported_url |
  | `https://vimeo.com/123456` | unsupported_url |
  | `https://www.youtube.com/@somechannel` | unsupported_url |
  | `https://www.youtube.com/watch?v=short` | unsupported_url |
  | `https://www.youtube.com/watch` | unsupported_url |
  | `hello world` | invalid_url |
  | `` (empty) and `   ` | invalid_url |
  | `localhost` | invalid_url |

- [x] `canonical_url()` for the three kinds as in Files
- [x] `resolve_mode` behaves as in Files (one test per rule)
- [x] `split_lines("a\n\n  b \na\r\n")` → `["a", "b"]`
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No network access, no yt-dlp in this module.
- No regex over the whole URL as the only parser: use `urllib.parse`.

## Report

Implemented on branch `task/004` (based on `origin/develop`). `scripts/check.sh` green.

- `backend/src/betterspotify/youtube_url.py`: `YoutubeRef` with `canonical_url()`, `UrlError` with `code`, and
  `parse_youtube_url`, `resolve_mode`, `split_lines`. Parsing uses `urllib.parse`; hosts are lowercased with a leading
  `www.` or `m.` removed, video/playlist IDs are validated with the specified regexes, mix playlists (`RD…`) and invalid
  `list` parameters on video URLs are ignored, and `playlist?list=RD…` is refused with `unsupported_url`.
- `backend/tests/test_youtube_url.py`: parametrized parsing table with every acceptance row, canonical URLs,
  `resolve_mode` rules and `split_lines`.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 66 passed, frontend 5 passed

No findings. All acceptance criteria are met and covered by `backend/tests/test_youtube_url.py`; the parser uses `urllib.parse`, host/path/ID rules match the task and SPEC §3.1, and no existing tests or dependencies were changed.
