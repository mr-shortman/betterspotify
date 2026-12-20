# 005 Metadata heuristic

Status: done
Depends on: –
Milestone: M1

## Goal

A pure function derives title, artist, album and year from a yt-dlp info dict, following SPEC §3.3 "Metadata heuristic".

## Background

- Info dict keys used: `title`, `channel` (fallback `uploader`), `track`, `artist`, `artists` (list), `album`,
  `release_year`. Any of them can be missing or `None`.
- Per field, the first rule that yields a non-empty value wins:
  - title: `track` → right part of the split video title (cleaned) → whole video title (cleaned)
  - artist: `artists[0]` → `artist` (part before the first `", "`) → left part of the split → `clean_channel(channel)`
  - album: `album` → None; year: `release_year` if it is an int between 1900 and 2100 → None
- Split: the video title is split once, at the earliest position where any of ` - `, ` – `, ` — ` (with spaces)
  occurs. If either side is empty after
  stripping, the split does not count.
- Noise words, removed from titles only, case-insensitive, in `()` or `[]`: `official video`, `official music video`,
  `official audio`, `official lyric video`, `official lyrics video`, `lyric video`, `lyrics video`, `lyrics`, `lyric`,
  `audio`, `visualizer`, `official visualizer`, `music video`, `video`, `hd`, `hq`, `4k`, `official`. Everything else in
  brackets stays (`(Remastered 2011)`, `(feat. X)`, `(Live)`).
- `clean_channel`: strip; remove a trailing ` - Topic`; remove a trailing `VEVO` (case-insensitive, also without a space
  before it); strip again. If the result is empty, return the original stripped name.
- Collapse runs of whitespace to one space and strip in every cleaned value.

## Files

- `backend/src/betterspotify/metadata.py` (new):
  ```python
  @dataclass(frozen=True)
  class TrackMetadata:
      title: str
      artist: str
      album: str | None
      year: int | None

  def clean_title(title: str) -> str: ...
  def clean_channel(channel: str) -> str: ...
  def extract_metadata(info: Mapping[str, Any]) -> TrackMetadata: ...
  ```
  If no title can be derived at all, use `"Unknown title"`; no artist → `"Unknown artist"`.
- `backend/tests/test_metadata.py` (new): cases below as a parametrized test

## Acceptance criteria

- [x] `{"title": "Daft Punk - Get Lucky (Official Audio) ft. Pharrell Williams, Nile Rodgers", "channel": "DaftPunkVEVO"}`
      → title `Get Lucky ft. Pharrell Williams, Nile Rodgers`, artist `Daft Punk` — split at ` - `, `(Official Audio)` removed as noise, channel not needed
- [x] `{"title": "Adele - Hello [HD]", "channel": "AdeleVEVO"}` → `Hello`, `Adele` — `[HD]` removed as noise
- [x] `{"title": "Bohemian Rhapsody (Remastered 2011)", "channel": "Queen - Topic", "track": "Bohemian Rhapsody (Remastered 2011)", "artists": ["Queen"], "album": "A Night at the Opera", "release_year": 1975}`
      → `Bohemian Rhapsody (Remastered 2011)`, `Queen`, `A Night at the Opera`, 1975 — `track`/`artists[0]`/`album`/`release_year` all win, `(Remastered 2011)` kept
- [x] `{"title": "Some Song", "channel": "Some Artist - Topic"}` → `Some Song`, `Some Artist` — no split, `clean_channel` strips ` - Topic`
- [x] `{"title": "Artist – Title – Extended Mix (Lyrics)", "channel": "x"}` → `Title – Extended Mix`, `Artist` — earliest separator is ` – `, `(Lyrics)` removed, second `–` kept
- [x] `{"title": "Live at Wembley (Live)", "uploader": "Band"}` → `Live at Wembley (Live)`, `Band` — `(Live)` not a noise word, `uploader` fallback
- [x] `{"title": " - Title", "channel": "Chan"}` → split does not count → title `- Title`, artist `Chan` — empty left side invalidates the split
- [x] `{"title": "A - B", "artist": "X, Y", "channel": "c"}` → artist `X`, title `B` — `artist` rule beats split-left, split at ` - `
- [x] `{"title": "Song (Official Music Video)", "channel": "VEVO"}` → title `Song`, artist `VEVO` — noise removed, `clean_channel("VEVO")` empty → original name
- [x] `{"release_year": 3000, "title": "t", "channel": "c"}` → year None; `{}` → `Unknown title`, `Unknown artist` — year outside 1900–2100, empty info falls back to placeholders
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No network lookups (MusicBrainz etc.), no upload date as year.
- Do not remove `feat.`/`ft.` parts.

## Report

**Changed files**

- `backend/src/betterspotify/metadata.py` (new): `TrackMetadata` dataclass plus `clean_title`, `clean_channel` and
  `extract_metadata` implementing the SPEC §3.3 heuristic (rules per field, earliest-separator split, noise words in
  brackets, channel cleanup, whitespace collapse).
- `backend/tests/test_metadata.py` (new): parametrized tests for all acceptance-criteria cases plus direct cases for
  `clean_title` and `clean_channel` edge cases (`DaftPunkVEVO`, `VEVO`, ` - Topic`, whitespace).
- `tasks/005-metadata-heuristic.md`: status and report.

**Check commands**

- `scripts/check.sh`: green — backend ruff format/check clean, mypy clean, 99 passed; frontend typecheck, 5 passed,
  build OK.

**Acceptance criteria**: all met (see checked boxes above); every criterion is a test case in `test_metadata.py`.

**Deviations and open questions**

- `# noqa: RUF001` on the separator line and the two en-dash test lines: ruff's ambiguous-unicode rule conflicts with
  the ` – `/` — ` separators the task requires; configuring ruff would mean editing `backend/pyproject.toml`, which is
  off-limits.
- Interpretations for cases the criteria do not cover: whitespace-only/empty `album` becomes `None`; if cleaning a
  title candidate yields an empty string the next title rule applies (so a `track` of only noise words falls through to
  the video title, and ultimately to `Unknown title`); `channel` falls back to `uploader` only when `channel` is
  missing or `None` (an empty-string `channel` does not trigger the fallback); `album` is whitespace-collapsed like
  every other cleaned value.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 99 passed, frontend 5 passed

No findings. All acceptance criteria are met and proven by the parametrized cases in `backend/tests/test_metadata.py`;
field rule order, earliest-separator split with empty-side invalidation, noise removal in `()`/`[]` while keeping other
brackets, `clean_channel` (` - Topic`, case-insensitive `VEVO`, empty-result fallback), whitespace collapse and year
bounds match SPEC §3.3 and the task. Only the named files were changed; no dependencies or existing tests were touched.
