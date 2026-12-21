# 048 Spotify: link parser and CSV parser

Status: done
Depends on: –
Milestone: M4

## Goal

A new module `spotify.py` turns a pasted Spotify playlist link into a playlist id and an uploaded CSV export into a
`SpotifyPlaylist` with its tracks. Pure functions, no network.

## Background

- SPEC §3.6 "Reading the track list", decisions 23 and 28, appendix C (`invalid_csv`, `empty_playlist`).
- Link errors reuse `UrlError` from `betterspotify.youtube_url` (codes `invalid_url` / `unsupported_url`), so the API can
  map both parsers the same way.
- Link rules for `parse_spotify_playlist_url(text)`:
  1. Strip. Empty or containing whitespace → `invalid_url`.
  2. Starts with `spotify:` (case-insensitive): must be exactly `spotify:playlist:{id}` with a valid id, else
     `unsupported_url`.
  3. Otherwise add `https://` when there is no `://`, `urlsplit`; host lowercased without `www.`. No host or no `.` in
     the host → `invalid_url`; host other than `open.spotify.com` → `unsupported_url`.
  4. Path segments without empty ones; drop a first segment matching `intl-[a-z]{2}(-[a-z]{2})?` (case-insensitive),
     then a first segment `embed`. What remains must be exactly `["playlist", id]`, else `unsupported_url`. Query and
     fragment are ignored.
  - Valid id: `[A-Za-z0-9]{22}` (`PLAYLIST_ID_RE`).
- CSV rules for `parse_spotify_csv(data: bytes, name: str)`:
  - Decode with `utf-8-sig`; a `UnicodeDecodeError` → `SpotifyError("invalid_csv", …)`. Read with `csv.DictReader`.
  - Header names are matched case-insensitively after stripping. The first header present from each alias list wins:

    | Field | Header aliases |
    |---|---|
    | title (required) | `Track Name`, `Track name`, `Title`, `Name`, `Song` |
    | artists (required) | `Artist Name(s)`, `Artist Name`, `Artist name`, `Artists`, `Artist` |
    | album | `Album Name`, `Album`, `Album name` |
    | duration_ms | `Duration (ms)`, `Track Duration (ms)`, `Duration_ms` |
    | release date | `Release Date`, `Album Release Date` |
    | spotify id | `Track URI`, `Spotify - id`, `Spotify ID`, `Track ID`, `URI` |

    No header row, or no title or no artists column → `invalid_csv`.
  - Per row: title stripped; rows with empty title are skipped. Artists: split the cell at `,` and `;`, strip, drop empty
    parts; rows without any artist are skipped. Album: stripped, empty → None. Duration: `int(float(cell))` when it
    parses and is > 0, else None. Year: the first 4 characters of the release date when they are 4 digits, else None.
    Spotify id: from `spotify:track:{id}` or an `open.spotify.com/track/{id}` URL or a bare 22-character id; anything
    else → None.
  - At most `SPOTIFY_TRACK_LIMIT` (500) tracks are kept; `truncated` is true when more usable rows exist.
  - Zero usable rows → `SpotifyError("empty_playlist", …)`.
  - `SpotifyPlaylist(playlist_id=None, name=…, cover_url=None, tracks=…, truncated=…)`, where name is `name.strip()[:100]`
    or `"Spotify playlist"` when that is empty (the API passes the form field or the file name without extension).
- Known gap (accepted): an artist whose name contains a comma (e.g. "Tyler, The Creator") is split into two artists by
  the CSV parser. The link path (task 049) gets clean artist lists.

## Files

- `backend/src/betterspotify/spotify.py` (new):
  - `SPOTIFY_TRACK_LIMIT = 500`, `PLAYLIST_ID_RE`
  - `@dataclass(frozen=True) class SpotifyTrack`: `spotify_id: str | None`, `title: str`, `artists: tuple[str, ...]`,
    `album: str | None`, `year: int | None`, `duration_ms: int | None`
  - `@dataclass(frozen=True) class SpotifyPlaylist`: `playlist_id: str | None`, `name: str`, `cover_url: str | None`,
    `tracks: tuple[SpotifyTrack, ...]`, `truncated: bool`
  - `class SpotifyError(Exception)` with `code: str` and `detail: str` (like `DownloadError`)
  - `parse_spotify_playlist_url(text: str) -> str` (raises `UrlError`)
  - `canonical_playlist_url(playlist_id: str) -> str` → `https://open.spotify.com/playlist/{id}`
  - `parse_spotify_csv(data: bytes, name: str) -> SpotifyPlaylist`
- `backend/tests/test_spotify_parsing.py` (new): the cases below.

## Acceptance criteria

- [x] `parse_spotify_playlist_url(x)` returns `37i9dQZF1DX4UtSsGT1Sbe` for each of:
      `https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe?si=abc`,
      `open.spotify.com/intl-de/playlist/37i9dQZF1DX4UtSsGT1Sbe`, `www.open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe/`,
      `https://open.spotify.com/embed/playlist/37i9dQZF1DX4UtSsGT1Sbe`, `spotify:playlist:37i9dQZF1DX4UtSsGT1Sbe`
- [x] `unsupported_url` for `https://open.spotify.com/track/39lSeqnyjZJejRuaREfyLL`, `spotify:album:02tfQwJSOLP77oCd9U8bqm`,
      `https://open.spotify.com/playlist/short`, `https://www.youtube.com/watch?v=dQw4w9WgXcQ`;
      `invalid_url` for `""`, `"hello world"`, `"spotify"`
- [x] An Exportify-style CSV (`Track URI,Track Name,Album Name,Artist Name(s),Release Date,Duration (ms)` with a row
      `spotify:track:39lSeqnyjZJejRuaREfyLL,Hungry Like the Wolf - 2009 Remaster,Rio,Duran Duran,1982-05-10,220626`)
      gives one track with id `39lSeqnyjZJejRuaREfyLL`, artists `("Duran Duran",)`, album `Rio`, year 1982,
      duration 220626
- [x] A TuneMyMusic-style CSV (`Track name,Artist name,Album,Playlist name,Type,ISRC,Spotify - id`) is parsed; the
      artist cell `KAROL G, Judeline;rusowsky` gives three artists
- [x] A UTF-8 file with BOM and lowercase headers is parsed; rows with empty title or artist are skipped
- [x] 501 usable rows → 500 tracks and `truncated` true; a CSV without an artist column → `invalid_csv`; only a header
      row → `empty_playlist`; bytes `b"\xff\xfe\x00"` → `invalid_csv`
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No network access and no HTTP client in this task (task 049).
- Do not change `youtube_url.py`; only import `UrlError` from it.

## Report

(written by the implementer)

### Changed files

- `backend/src/betterspotify/spotify.py` (new): `SPOTIFY_TRACK_LIMIT`, `PLAYLIST_ID_RE`, the frozen dataclasses
  `SpotifyTrack`/`SpotifyPlaylist`, `SpotifyError(code, detail)` (like `DownloadError`), `parse_spotify_playlist_url`
  (raises `UrlError` from `youtube_url.py`, which is unchanged), `canonical_playlist_url` and `parse_spotify_csv`
  (utf-8-sig decode, case-insensitive header aliases, row cleaning, 500-track limit with `truncated`).
- `backend/tests/test_spotify_parsing.py` (new): one test per acceptance criterion plus the exact-500 case,
  `canonical_playlist_url`, name trimming/capping and the track-id forms (`spotify:track:`, bare id,
  `open.spotify.com/track/` URL).

### Check commands

- `scripts/check.sh`: green — backend 420 passed (1 network test deselected), mypy and ruff clean,
  frontend 278 passed (36 files), typecheck and build green.

### Acceptance criteria

- All met; see the checked boxes.

### Deviations and open questions

- None. Per the task text the `intl-[a-z]{2}(-[a-z]{2})?` segment is matched case-insensitively, the `embed` segment
  and the `playlist` segment are matched exactly in lower case; `spotify:` URI parts are compared case-insensitively.
- The known comma-in-artist-name gap ("Tyler, The Creator" splits into two artists) is implemented as specified.

### Rework 1

- Changed files: `backend/src/betterspotify/spotify.py` (`_parse_spotify_track_id` now requires exactly
  `["track", id]` path segments), `backend/tests/test_spotify_parsing.py` (BOM test now also skips rows with an empty
  artist cell; new `test_parse_spotify_csv_track_id_forms` and `test_parse_spotify_csv_invalid_track_id_is_none`).
- `scripts/check.sh`: green — backend tests passed (1 network test deselected), mypy and ruff clean, frontend tests,
  typecheck and build green.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 420 passed (1 deselected), mypy and ruff clean, frontend 278 passed in 36 files, typecheck and vite build green
- [x] `backend/tests/test_spotify_parsing.py:95` `test_parse_spotify_csv_bom_lowercase_headers_and_skipped_rows`: the criterion says rows with an empty title **or artist** are skipped, but the test only includes a row with an empty title (`,Missing Title,Album`); a regression that keeps rows with no artist would still pass. Expected: include a row with a title and an empty artist cell, e.g. `"Missing Artist,,Album"` (or `"Missing Artist, ; ,Album"`), and keep the existing assertion that only `Kept Title` is returned. The implementation already skips such rows at `spotify.py:165-169`. — Fixed: added the `"Missing Artist,,Album"` and `"Missing Artist, ; ,Album"` rows; only `Kept Title` is still asserted.
- [x] `backend/src/betterspotify/spotify.py:130` `_parse_spotify_track_id`: `len(segments) >= 2` accepts URLs with extra path segments, e.g. `Track URI` = `https://open.spotify.com/track/39lSeqnyjZJejRuaREfyLL/extra` yields id `39lSeqnyjZJejRuaREfyLL`, although the task accepts only an `open.spotify.com/track/{id}` URL and says anything else → None. Expected: require exactly `segments == ["track", id]` (`len(segments) == 2`; trailing slashes are already removed by filtering empty segments) and add a CSV test asserting the `spotify_id` is `None` for the `/extra` URL. — Fixed: require `len(segments) == 2`; added `test_parse_spotify_csv_invalid_track_id_is_none` covering `/extra`, a short id, a `spotify:album:` URI and a foreign host, plus `test_parse_spotify_csv_track_id_forms` for the valid forms.

### Round 2 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 428 passed (1 deselected), mypy and ruff clean, frontend 278 passed in 36 files, typecheck and vite build green
- No findings. Earlier round findings verified fixed (`test_parse_spotify_csv_bom_lowercase_headers_and_skipped_rows` now covers empty artist cells; `_parse_spotify_track_id` requires exactly `["track", id]` with tests for valid and invalid forms).
