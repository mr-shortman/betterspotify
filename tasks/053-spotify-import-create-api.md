# 053 Spotify imports: create from link or CSV, list, detail, delete

Status: done
Depends on: 049, 052
Milestone: M4

## Goal

Users can start a Spotify import from a playlist link or a CSV file. The server stores the track list as a Spotify
import in status `searching` with every track `pending`; the import can be listed, read and deleted. Nothing is
searched yet (task 054).

## Background

- SPEC §3.6, appendix B "Spotify imports" (first five rows) and the shared objects `SpotifyImport`,
  `SpotifyCandidate`, `SpotifyImportTrack`, `SpotifyImportDetail`; appendix A status rules; appendix C codes.
- New module `spotify_import.py` holds the logic and output models (like `importer.py`), the router
  `api/spotify_imports.py` only parses requests and maps errors (like `api/imports.py`).
- Output models (`ApiModel`, `from_attributes` where useful):
  - `ScoreBreakdownOut {title, artist, duration, channel, penalty: int}`
  - `SpotifyCandidateOut {youtube_id: str, title: str, channel: str, duration_s: int | None, thumbnail_url: str | None,
    source: Literal["search", "known", "link"], score: int, breakdown: ScoreBreakdownOut, penalty_words: list[str],
    existing_track_id: int | None}`
  - `SpotifyImportTrackOut`, `SpotifyImportOut`, `SpotifyImportDetailOut` with exactly the fields of appendix B
    (`created_at: UtcDateTime`).
  - A stored candidate (`spotify_import_tracks.candidates[i]`) is a dict with every `SpotifyCandidateOut` field except
    `existing_track_id`. `existing_track_id` is filled while building the output: one query `youtube_id → tracks.id`
    over all candidate ids of the import (any track status).
- `create_spotify_import(db, user, playlist, *, source, url)`: one `SpotifyImport` (`name` = `playlist.name`,
  `spotify_playlist_id` = `playlist.playlist_id`, `cover_url`, `truncated`, `status="searching"`, `total` = number of
  tracks, `searched=0`, `created_at=utcnow()`) and one `SpotifyImportTrack` per track in order (`position` 0…n-1,
  `artists=list(track.artists)`, `search_status="pending"`, `candidates=[]`); commit.
- `refresh_spotify_import(imp)`: recount per appendix A (`total`, `searched` = tracks not `pending`; `searching` →
  `review` when no track is `pending`; `imported` never changes). Used by tasks 054–056.
- `get_own_import(db, import_id, user)`: the import if `user_id == user.id`, else 404 `spotify_import_not_found`
  (admins too).
- `SpotifyError` → `AppError`: `spotify_playlist_not_found` 404, `spotify_unavailable` 502, `invalid_csv` 400,
  `empty_playlist` 422 (message = the error's detail). `UrlError` → 400 with its code.
- Link: `parse_spotify_playlist_url(body.url)`, `request.app.state.spotify_client.fetch_playlist(id)`, `source="link"`,
  `url=canonical_playlist_url(id)`.
- CSV: multipart field `file` (`UploadFile`) and optional form field `name`. Read at most 2 MB + 1 byte; more than
  2 MB → 413 `too_large`. Name = `name` form field if not blank, else the file name without its extension, else
  `"Spotify playlist"`. `parse_spotify_csv(data, name)`, `source="csv"`, `url` = the file name or `"playlist.csv"`.
- List: own imports, `id` desc, max 50 (`SpotifyImportOut`, no tracks).
- `main.py`: `app.state.spotify_client = WebPlayerSpotifyClient(settings)` next to the downloader (tests replace it with
  `FakeSpotifyClient` from `tests/spotify_fakes.py`, like `app.state.downloader`).

## Files

- `backend/src/betterspotify/spotify_import.py` (new): output models, `create_spotify_import`,
  `refresh_spotify_import`, `get_own_import`, `import_out(imp) -> SpotifyImportOut`,
  `import_detail_out(db, imp) -> SpotifyImportDetailOut`, `track_out(db, row) -> SpotifyImportTrackOut`,
  `spotify_app_error(exc: SpotifyError) -> AppError`
- `backend/src/betterspotify/api/spotify_imports.py` (new): `router = APIRouter(prefix="/api/spotify-imports")`,
  `get_spotify_client(request)`, the five endpoints
- `backend/src/betterspotify/main.py`: `app.state.spotify_client`
- `backend/tests/test_spotify_imports_api.py` (new)

## Acceptance criteria

- [x] `POST /api/spotify-imports {"url": "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe"}` with a fake playlist
      of 3 tracks → 201, `status: "searching"`, `total: 3`, `searched: 0`, `source: "link"`, `url` canonical, 3 tracks
      with `search_status: "pending"`, `candidates: []`, `selected_youtube_id: null`, positions 0–2
- [x] Unknown id → 404 `spotify_playlist_not_found`; fake raising `spotify_unavailable` → 502; `empty_playlist` → 422;
      a YouTube link → 400 `unsupported_url`; `"hello"` → 400 `invalid_url`
- [x] `POST /api/spotify-imports/csv` with an Exportify CSV named `Road Trip.csv` and no `name` → 201, `name: "Road Trip"`,
      `source: "csv"`, `url: "Road Trip.csv"`, `spotify_playlist_id: null`; with `name=Summer` → `name: "Summer"`;
      a 3 MB file → 413 `too_large`; a CSV without artist column → 400 `invalid_csv`
- [x] `GET /api/spotify-imports` lists only the caller's imports, newest first; `GET /api/spotify-imports/{id}` of
      another user's import → 404 `spotify_import_not_found` (also for an admin)
- [x] Output: a track row whose stored candidates contain a `youtube_id` that is a library track gets that track's id
      as `existing_track_id`, others `null` (insert candidates directly in the test)
- [x] `refresh_spotify_import`: an import with all tracks `done`/`failed` becomes `review`; an `imported` one stays
      `imported`
- [x] `DELETE /api/spotify-imports/{id}` → 204, tracks gone; another user's → 404
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No YouTube search here (task 054), no review actions (055), no confirm (056).
- Do not call Spotify from tests; always use `FakeSpotifyClient`.

## Report

- `backend/src/betterspotify/spotify_import.py`: new module with output models, `create_spotify_import`, `refresh_spotify_import`, `get_own_import`, `import_out`, `import_detail_out`, `track_out`, `spotify_app_error`, and candidate `existing_track_id` lookup.
- `backend/src/betterspotify/api/spotify_imports.py`: new router with link creation, CSV upload (2 MB limit), list, detail and delete endpoints.
- `backend/src/betterspotify/main.py`: added `app.state.spotify_client = WebPlayerSpotifyClient(settings)`.
- `backend/tests/test_spotify_imports_api.py`: new API and status-refresh tests using `FakeSpotifyClient`.

Checks:
- `scripts/check.sh`: green — backend 496 passed (1 deselected), frontend 278 passed, typecheck and build green.

Acceptance criteria:
- [x] Link creation: 201, `searching`, total 3, searched 0, source `link`, canonical URL, pending tracks with empty candidates, no selection, positions 0–2.
- [x] Link errors: 404 `spotify_playlist_not_found`, 502 `spotify_unavailable`, 422 `empty_playlist`, YouTube link 400 `unsupported_url`, `"hello"` 400 `invalid_url`.
- [x] CSV upload: name from filename (`Road Trip`), `name` form override (`Summer`), source/url/playlist id correct, > 2 MB 413 `too_large`, missing artist column 400 `invalid_csv`.
- [x] List only own newest first; detail of another user's import 404 `spotify_import_not_found` also for admins.
- [x] Candidate `existing_track_id` filled from library tracks of any status, others null; candidates returned score-descending.
- [x] `refresh_spotify_import` recounts total/searched, turns `searching` into `review` when no track is pending, keeps `imported`.
- [x] DELETE returns 204, removes tracks; another user's delete 404.
- [x] `scripts/check.sh` green.

Deviations: none. Output candidates are also sorted by score descending when serialized (matching appendix B).

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 496 passed (1 deselected), frontend 278 passed, typecheck and build green
No findings.
