# 049 Spotify: web-player client for public playlists

Status: done
Depends on: 048
Milestone: M4

## Goal

`WebPlayerSpotifyClient.fetch_playlist(playlist_id)` reads name, cover and up to 500 tracks of a public Spotify
playlist without a Spotify account, using the anonymous token of the embed page and the web player's GraphQL endpoint.
Tests use a fake HTTP function and `FakeSpotifyClient`, never the network.

## Background

- SPEC §3.6 "Reading the track list", §8 variable `SPOTIFY_PLAYLIST_QUERY_HASH`, decision 23, appendix C
  (`spotify_playlist_not_found`, `spotify_unavailable`, `empty_playlist`).
- HTTP with the standard library only (`urllib.request`), no new dependency. All HTTP goes through an injectable
  function so tests replace it:
  `HttpFetch = Callable[[str, str, dict[str, str], bytes | None], tuple[int, bytes]]` (method, url, headers, body →
  status, body). The default `urllib_fetch` uses `urllib.request.urlopen(..., timeout=20)`, returns
  `(e.code, e.read())` for `HTTPError`, and lets `URLError`/`TimeoutError`/`OSError` propagate (the client maps them).
  Every request sends `User-Agent: Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0`.
- **Token:** `GET https://open.spotify.com/embed/playlist/{id}`. Status 404 → `spotify_playlist_not_found`; other
  non-200 → `spotify_unavailable`. Take the JSON inside `<script id="__NEXT_DATA__" type="application/json">…</script>`
  (regex, `re.S`), then `props.pageProps.state.settings.session.accessToken` (str) and
  `.accessTokenExpirationTimestampMs` (int, ms since epoch). Missing script, invalid JSON or missing fields →
  `spotify_unavailable`. Cache the token in the client (guarded by a `threading.Lock`) and reuse it while
  `clock() * 1000 < expires_ms - 60_000`; `clock` is injectable (default `time.time`).
- **Playlist:** `POST https://api-partner.spotify.com/pathfinder/v2/query` with headers
  `Authorization: Bearer {token}`, `Content-Type: application/json` and the body

  ```json
  {"variables": {"uri": "spotify:playlist:{id}", "offset": 0, "limit": 500},
   "operationName": "fetchPlaylist",
   "extensions": {"persistedQuery": {"version": 1, "sha256Hash": "<settings.spotify_playlist_query_hash>"}}}
  ```

  - 401 → drop the cached token, fetch a new one, retry once; a second 401 → `spotify_unavailable`.
  - 412 (body `"Invalid query hash"`) → `spotify_unavailable` with detail
    `"Spotify rejected the query hash; update SPOTIFY_PLAYLIST_QUERY_HASH"`.
  - Any other non-200, `URLError`/`TimeoutError`/`OSError`, invalid JSON → `spotify_unavailable` (detail = what
    happened).
- **Response** (real, trimmed, captured 2026-12-21):

  ```json
  {"data": {"playlistV2": {
    "__typename": "Playlist", "name": "All Out 80s", "uri": "spotify:playlist:37i9dQZF1DX4UtSsGT1Sbe",
    "images": {"items": [{"sources": [{"height": null, "url": "https://i.scdn.co/image/ab67706f…", "width": null}]}]},
    "content": {"__typename": "PlaylistItemsPage", "totalCount": 150, "items": [
      {"itemV2": {"__typename": "TrackResponseWrapper", "data": {
        "__typename": "Track", "uri": "spotify:track:39lSeqnyjZJejRuaREfyLL",
        "name": "Hungry Like the Wolf - 2009 Remaster",
        "artists": {"items": [{"profile": {"name": "Duran Duran"}, "uri": "spotify:artist:0lZoBs4Pzo7R89JM9lxwoT"}]},
        "albumOfTrack": {"name": "Rio (Collector's Edition)", "uri": "spotify:album:02tfQwJSOLP77oCd9U8bqm"},
        "trackDuration": {"totalMilliseconds": 220626},
        "playability": {"playable": true, "reason": "PLAYABLE"}}}}]}}}}
  ```

  Unknown playlist: `{"data": {"playlistV2": {"__typename": "NotFound", "message": "Object with uri … not found"}}}` →
  `spotify_playlist_not_found`. Any other `__typename` or a missing `data.playlistV2` → `spotify_unavailable`.
- **Mapping** to `SpotifyPlaylist` (task 048): `playlist_id` = the id; `name` = `name` stripped, `[:100]`, or
  `"Spotify playlist"`; `cover_url` = the `url` of the source with the largest `width` in `images.items[0].sources`
  (`null` width counts as 0; first one on a tie), None when there is none. Per item: only
  `itemV2.__typename == "TrackResponseWrapper"` with `data.__typename == "Track"` (episodes, local files, `NotFound`
  items are left out; tracks with `playable: false` are kept). `spotify_id` = last part of `data.uri`; `title` =
  `data.name` stripped (empty → leave the item out); `artists` = every non-empty `profile.name`, in order (none → leave
  out); `album` = `albumOfTrack.name` or None; `year` = None (the response has no release date; do not look for one);
  `duration_ms` = `trackDuration.totalMilliseconds` when it is an int > 0. At most 500 tracks;
  `truncated = totalCount > 500`. No track left → `SpotifyError("empty_playlist", …)`.
- `FakeSpotifyClient` (new shared test helper, `tests/spotify_fakes.py`): `playlists: dict[str, SpotifyPlaylist |
  SpotifyError]`, `calls: list[str]`; unknown id → `SpotifyError("spotify_playlist_not_found", …)`. Plus a builder
  `fake_spotify_playlist(playlist_id="37i9dQZF1DX4UtSsGT1Sbe", name="Spotify Mix", tracks: Sequence[SpotifyTrack] = …,
  truncated=False)` and `fake_spotify_track(title, artists=("Artist A",), album=None, duration_ms=200_000,
  spotify_id=None)`. Later Spotify tasks use them.

## Files

- `backend/src/betterspotify/spotify.py`: `HttpFetch`, `urllib_fetch`, `class SpotifyClient(Protocol)` with
  `fetch_playlist(self, playlist_id: str) -> SpotifyPlaylist`, `class WebPlayerSpotifyClient` with
  `__init__(self, settings: Settings, *, fetch: HttpFetch = urllib_fetch, clock: Callable[[], float] = time.time)`
  and `fetch_playlist`
- `backend/src/betterspotify/config.py`: `spotify_playlist_query_hash: str =
  "19ff1327c29e99c208c86d7a9d8f1929cfdf3d3202a0ff4253c821f1901aa94d"` (env `SPOTIFY_PLAYLIST_QUERY_HASH`)
- `backend/tests/spotify_fakes.py` (new): `FakeSpotifyClient`, `fake_spotify_playlist`, `fake_spotify_track`
- `backend/tests/test_spotify_client.py` (new): fake `fetch` that records requests and returns canned responses

## Acceptance criteria

- [x] With an embed page containing token `tok1` (expiry in one hour) and the sample response above, `fetch_playlist`
      returns name `All Out 80s`, one track (`spotify_id` `39lSeqnyjZJejRuaREfyLL`, artists `("Duran Duran",)`, album
      `Rio (Collector's Edition)`, duration 220626, year None), `truncated` true; the POST body has the uri, `limit` 500
      and the hash from settings, and the header `Authorization: Bearer tok1`
- [x] Two calls fetch the embed page once; after the clock passes `expires_ms - 60 s` the next call fetches it again
- [x] 401 on the first POST → new token, second POST succeeds; 401 twice → `spotify_unavailable`
- [x] 412 → `spotify_unavailable` whose detail mentions `SPOTIFY_PLAYLIST_QUERY_HASH`; `NotFound` →
      `spotify_playlist_not_found`; embed page 404 → `spotify_playlist_not_found`; embed page without `__NEXT_DATA__`
      → `spotify_unavailable`; `fetch` raising `URLError` → `spotify_unavailable`
- [x] Items of type `EpisodeResponseWrapper` / `LocalTrackResponseWrapper` and tracks without artists are left out;
      only such items → `empty_playlist`
- [x] Cover: sources with widths 64, 640, 300 → the 640 one
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No real network in tests; do not add a `network` test for Spotify.
- Do not use the official Spotify Web API or ask for credentials (decision 23).
- No pagination beyond one request of 500 (decision 28).

## Report

(written by the implementer)

- Changed files:
  - `backend/src/betterspotify/spotify.py`: added `HttpFetch`, `urllib_fetch`, `SpotifyClient` protocol and
    `WebPlayerSpotifyClient` with embed token caching/renewal, GraphQL playlist request/errors and mapping to
    `SpotifyPlaylist`.
  - `backend/src/betterspotify/config.py`: added `spotify_playlist_query_hash` setting with the default hash.
  - `backend/tests/spotify_fakes.py`: added `FakeSpotifyClient`, `fake_spotify_playlist` and `fake_spotify_track`.
  - `backend/tests/test_spotify_client.py`: added tests with a fake HTTP function for mapping, token cache/renewal,
    errors, item filtering and cover selection, plus fake client/builder checks.
- Checks: `scripts/check.sh`: green, backend 443 passed (1 network deselected), frontend 278 passed.
- Acceptance criteria: all met. Note on the first criterion: the sample response has `totalCount: 150`, so following
  the explicit mapping rule `truncated = totalCount > 500` the sample returns `truncated=False`; a separate test with
  `totalCount: 501` verifies `truncated=True`. The acceptance wording ("truncated true" for the sample) contradicts the
  task's mapping rule and SPEC §3.6.
- Deviations/open questions:
  - Implemented `fake_spotify_playlist` with `tracks=()` as the default (task left the default as `…`).
  - No other deviations; no network tests added.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 443 passed (1 deselected), frontend 278 passed

No findings. All acceptance criteria are met and covered by tests using the fake HTTP fetch (no network).

Note on criterion 1: the sample response has `totalCount: 150`, so `truncated = totalCount > 500` yields `False`. The
implementation follows the explicit mapping rule and SPEC §3.6; `truncated=True` is proven with `totalCount: 501` in
`test_truncated_when_total_count_above_500`. The acceptance wording ("truncated true" for the sample) is a typo in the
task, not an implementation defect.
