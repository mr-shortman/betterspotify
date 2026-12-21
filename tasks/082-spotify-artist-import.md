# 082 Spotify artist import (foundation: parse + fetch + accept artist links)

Status: open
Depends on: –
Milestone: M6

## Goal

A Spotify artist link (`open.spotify.com/artist/{id}` or `spotify:artist:{id}`) can be imported: the server reads the
artist's discography and runs it through the existing Spotify import pipeline (search → review → confirm), producing a
new private playlist. This task delivers the parse + fetch + API acceptance + frontend detection; the matcher, review
and confirm are reused unchanged.

## Background

The current Spotify scope is playlists only (SPEC decision 28). This task widens it to artist links. The web-player
client already reads the anonymous token and calls the GraphQL endpoint with a persisted query hash
(`SPOTIFY_PLAYLIST_QUERY_HASH`, `WebPlayerSpotifyClient.fetch_playlist`). Artist discography uses a *different*
persisted query (`fetchArtistDiscographyAll`-style). Mirror the playlist approach exactly:

- New config `spotify_artist_query_hash` (env `SPOTIFY_ARTIST_QUERY_HASH`). Because the correct hash/response mapping
  must be verified against Spotify, default it to an empty string; `fetch_artist` with an empty hash raises
  `spotify_unavailable` ("update SPOTIFY_ARTIST_QUERY_HASH"). This matches how `SPOTIFY_PLAYLIST_QUERY_HASH` can be
  updated without a release.
- `fetch_artist(artist_id)` returns a `SpotifyPlaylist` (name = artist name, `playlist_id=None`, tracks = discography,
  `truncated` when over 500). Reuse `_parse_web_track` for each track; map the artist's track-list shape defensively.
- `parse_spotify_artist_url(text)` returns the 22-char artist id, raising `UrlError` (`invalid_url`/`unsupported_url`)
  exactly like `parse_spotify_playlist_url`. Artist links only; other Spotify link types stay `unsupported_url`.

## Files

- `backend/src/betterspotify/config.py`: `spotify_artist_query_hash: str = ""` (env `SPOTIFY_ARTIST_QUERY_HASH`).
- `backend/src/betterspotify/spotify.py`: `parse_spotify_artist_url`, `canonical_artist_url`; `SpotifyClient` protocol
  gains `fetch_artist(artist_id) -> SpotifyPlaylist`; `WebPlayerSpotifyClient.fetch_artist` (token reuse, operation with
  the artist hash, `_parse_artist`).
- `backend/src/betterspotify/spotify_import.py`: `create_spotify_import` accepts artist links (source `"link"`,
  `url` = canonical artist URL, `spotify_playlist_id=None`).
- `backend/src/betterspotify/api/spotify_imports.py`: `POST /api/spotify-imports` routes artist links through the
  artist fetch.
- `frontend/src/lib/spotify.ts`: detect artist links (used by the import page / search detection).
- Tests: `backend/tests/test_spotify_parsing.py`, `test_spotify_client.py` (fake `HttpFetch`), `test_spotify_imports_api.py`.

## Acceptance criteria

- [ ] `parse_spotify_artist_url("https://open.spotify.com/artist/1Xyo4u8uXC1cM7sEhH4uY")` returns the artist id;
      track/playlist/album links and garbage raise `unsupported_url`/`invalid_url`.
- [ ] `WebPlayerSpotifyClient.fetch_artist` returns a `SpotifyPlaylist` with the artist's tracks (fake fetch fixture);
      empty hash → `spotify_unavailable`.
- [ ] `POST /api/spotify-imports` with an artist link creates a `spotify_import` (status `searching`) whose tracks are
      the artist's discography in order (fake client).
- [ ] `looksLikeSpotifyUrl`-style detection recognises artist links.
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change the matcher, scoring, review or confirm flow.
- Do not add artist albums/track grouping in the review page (flat track list, like a playlist import).
- No network in tests (use `spotify_fakes.py` / a fake `HttpFetch`).

## Report

(written by the implementer)

## Review

(written by the reviewer)
