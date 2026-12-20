# 005 Metadata heuristic

Status: open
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

- [ ] `{"title": "Daft Punk - Get Lucky (Official Audio) ft. Pharrell Williams, Nile Rodgers", "channel": "DaftPunkVEVO"}`
      → title `Get Lucky ft. Pharrell Williams, Nile Rodgers`, artist `Daft Punk`
- [ ] `{"title": "Adele - Hello [HD]", "channel": "AdeleVEVO"}` → `Hello`, `Adele`
- [ ] `{"title": "Bohemian Rhapsody (Remastered 2011)", "channel": "Queen - Topic", "track": "Bohemian Rhapsody (Remastered 2011)", "artists": ["Queen"], "album": "A Night at the Opera", "release_year": 1975}`
      → `Bohemian Rhapsody (Remastered 2011)`, `Queen`, `A Night at the Opera`, 1975
- [ ] `{"title": "Some Song", "channel": "Some Artist - Topic"}` → `Some Song`, `Some Artist`
- [ ] `{"title": "Artist – Title – Extended Mix (Lyrics)", "channel": "x"}` → `Title – Extended Mix`, `Artist`
- [ ] `{"title": "Live at Wembley (Live)", "uploader": "Band"}` → `Live at Wembley (Live)`, `Band`
- [ ] `{"title": " - Title", "channel": "Chan"}` → split does not count → title `- Title`, artist `Chan`
- [ ] `{"title": "A - B", "artist": "X, Y", "channel": "c"}` → artist `X`, title `B`
- [ ] `{"title": "Song (Official Music Video)", "channel": "VEVO"}` → title `Song`, artist `VEVO`
- [ ] `{"release_year": 3000, "title": "t", "channel": "c"}` → year None; `{}` → `Unknown title`, `Unknown artist`
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No network lookups (MusicBrainz etc.), no upload date as year.
- Do not remove `feat.`/`ft.` parts.

## Report

(written by the implementer)

## Review

(written by the reviewer)
