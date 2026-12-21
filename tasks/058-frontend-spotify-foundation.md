# 058 Frontend: Spotify types, error texts, link detection, server events

Status: open
Depends on: 056, 057, 065
Milestone: M4

## Goal

The frontend knows the Spotify import API: types, translated error codes, Spotify link detection (also for the global
paste), score levels, and live cache updates from the two new server events. No new page yet.

## Background

- SPEC appendix B "Spotify imports", shared objects `SpotifyImport`, `SpotifyCandidate`, `SpotifyImportTrack`,
  `SpotifyImportDetail`, "Events" (`spotify_import`, `spotify_import_track`), appendix C (new codes), §3.6 score labels,
  §6.2 "Import". Query keys `["spotify-imports"]` (list) and `["spotify-import", id]` (detail), AGENTS.md.
- Types in `lib/types.ts` mirror appendix B exactly (snake_case fields):
  `SpotifyImportStatus = "searching" | "review" | "imported"`, `SpotifySearchStatus = "pending" | "done" | "failed"`,
  `SpotifyCandidateSource = "search" | "known" | "link"`, `ScoreBreakdown`, `SpotifyCandidate`, `SpotifyImportTrack`,
  `SpotifyImport`, `SpotifyImportDetail`; `ServerEvent` gets
  `{ type: "spotify_import"; data: SpotifyImport }` and
  `{ type: "spotify_import_track"; data: { import_id: number; track: SpotifyImportTrack } }`.
- Error texts (EN / DE), added to `errors.ts`:

  | Code | EN | DE |
  |---|---|---|
  | `spotify_import_not_found` | Spotify import not found. | Spotify-Import nicht gefunden. |
  | `spotify_playlist_not_found` | Spotify does not know this playlist or it is private. | Spotify kennt diese Playlist nicht oder sie ist privat. |
  | `spotify_unavailable` | Spotify could not be read. Try again later or ask an admin. | Spotify konnte nicht gelesen werden. Versuch es später oder frag einen Admin. |
  | `invalid_csv` | This CSV file has no title and artist columns. | Diese CSV-Datei hat keine Titel- und Künstler-Spalten. |
  | `empty_playlist` | The playlist has no tracks that can be imported. | Die Playlist hat keine importierbaren Titel. |
  | `not_a_candidate` | This video is not one of the matches. | Dieses Video gehört nicht zu den Treffern. |
  | `spotify_import_not_ready` | The search is still running. | Die Suche läuft noch. |
  | `spotify_import_done` | This playlist was already imported. | Diese Playlist wurde schon importiert. |
  | `nothing_selected` | No track has a selected video. | Kein Titel hat ein ausgewähltes Video. |
  | `same_source` | The track already uses this video. | Der Titel nutzt dieses Video schon. |
  | `source_in_use` | Another track already uses this video. | Ein anderer Titel nutzt dieses Video schon. |

  Change `unsupported_url` to EN "Only YouTube video and playlist links and Spotify playlist links are supported." /
  DE "Nur YouTube-Video- und Playlist-Links sowie Spotify-Playlist-Links werden unterstützt."
- `lib/spotify.ts` (new):
  - `looksLikeSpotifyUrl(text)`: lowercased text contains `open.spotify.com/` or starts with `spotify:` (after trim)
  - `GOOD_SCORE = 80`, `AUTO_SELECT_SCORE = 60`, `scoreLevel(score: number): "good" | "check" | "poor"` (≥ 80 good,
    ≥ 60 check, else poor)
  - `youtubeThumbnail(candidate: SpotifyCandidate): string` → `candidate.thumbnail_url` or
    `https://i.ytimg.com/vi/{youtube_id}/mqdefault.jpg`
  - `youtubeWatchUrl(youtubeId: string): string` → `https://www.youtube.com/watch?v={id}`
- `usePasteImport`: a pasted Spotify link (outside text fields) also opens `/import?url=…`.
- `applyServerEvent`:
  - `spotify_import`: in every cached `["spotify-imports"]` list replace the import with the same id or prepend it;
    in `["spotify-import", id]` (if cached) merge the fields and keep `tracks`.
  - `spotify_import_track`: in `["spotify-import", import_id]` (if cached) replace the track with the same id.
  - `useServerEvents` listens to both event names (like `job`/`job_item`).

## Files

- `frontend/src/lib/types.ts`, `frontend/src/i18n/errors.ts`, `frontend/src/lib/spotify.ts` (new),
  `frontend/src/import/usePasteImport.ts`, `frontend/src/events/applyServerEvent.ts`,
  `frontend/src/events/useServerEvents.ts`
- Tests: `frontend/src/lib/spotify.test.ts` (new), extend `frontend/src/events/applyServerEvent.test.ts`, `frontend/src/i18n/errors.test.ts` and
  `frontend/src/import/usePasteImport.test.tsx`

## Acceptance criteria

- [ ] `looksLikeSpotifyUrl("https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe")`, `("spotify:playlist:x")` → true;
      `("https://youtu.be/x")` → false
- [ ] `scoreLevel(80)` → `"good"`, `scoreLevel(79)` and `scoreLevel(60)` → `"check"`, `scoreLevel(59)` → `"poor"`
- [ ] `youtubeThumbnail` uses `thumbnail_url` when set, else the `i.ytimg.com` URL
- [ ] `errorMessage` returns the EN and DE texts above for every new code (one test per code is enough as a loop over
      the table)
- [ ] A `spotify_import` event updates the import in a cached list and in a cached detail (tracks kept) and prepends an
      unknown import to the list; a `spotify_import_track` event replaces exactly that track in the cached detail
- [ ] Pasting `https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe` outside a text field navigates to
      `/import?url=…`
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No pages or components yet (tasks 059–062).
- No hard-coded UI strings outside `defineMessages`.

## Report

(written by the implementer)

## Review

(written by the reviewer)
