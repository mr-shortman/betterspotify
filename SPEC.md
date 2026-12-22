# Spec: betterspotify, self-hosted music streaming with YouTube as the source

**Version:** v1.4 · 2026-12-22 (v1.4 makes YouTube Music the source of everything the app searches itself and adds its
catalog with album and artist downloads, §3.9; v1.3 adds playback on other devices, §5.2 and §5.3; v1.1 added the Spotify playlist import, §3.6, and "Replace source", §3.7; v1.2 adds the
phone work: iOS playback, connection loss, offline music, §5.1, and the iOS shortcut, §3.8). All open
questions are resolved (see §11). Where this spec and a task file disagree, the task file wins for that task; report the
conflict in the task report.

---

## 1. Goal

A self-hosted, Spotify-style music app that runs on a home server. Music enters the system when someone picks it in the
YouTube Music search (§3.9), pastes a YouTube link or uploads own files (§3.10). The server downloads the audio track, stores it permanently and makes it available to every user of the household
or circle of friends: in the desktop browser and as an installable web app (PWA) on phones.

### Non-goals (for now)

- No search of regular YouTube. The app searches only YouTube Music (§3.9, §3.6); a regular YouTube video gets into the
  library only when a user pastes its link.
- No native app for iOS (decision 31), no Subsonic API
- No recommendations or algorithms (the "Haven't heard in a while" row in §6.2 is a fixed rule, not an algorithm)
- No video, audio only
- No subscriptions to channels or playlists, no splitting long mixes by chapters

---

## 2. Users and roles

| Role | May |
|---|---|
| **admin** | Everything a user may, plus: invite and manage users (change role, delete), delete any track, see the server overview (storage, all jobs, config), update yt-dlp, upload cookies.txt |
| **user** | Import links, download songs, albums and artists from YouTube Music, import Spotify playlists, upload own music files, listen to everything, own playlists, likes, history, edit metadata and replace the YouTube source of **any** track, rename and merge artists |

- The **first** account is created in the setup flow and is admin.
- Further accounts only via **invite link** (single use, expires after 7 days). An invite always creates a `user`; the admin
  can promote users afterwards. There is no open registration.
- There must always be at least one admin: demoting or deleting the last admin is refused (`last_admin`). An admin cannot
  delete their own account (`cannot_delete_self`).
- **The library is shared:** every imported track is visible to everyone. Library → "All tracks" has a filter
  "Added by me".
- **Separate per user:** playlists, likes ("Liked songs"), history, queue/player state, settings.
- Playlists are *private*, *shared* (others can listen and **follow**) or *collaborative* (others can additionally add
  tracks, remove tracks **they added themselves**, and reorder). Only the owner renames, changes description, cover,
  visibility, or deletes. Following puts the playlist into the follower's library and stays in sync with the owner's
  changes. Setting a playlist back to private removes all follows.
- **Deleting a user** (admin): imported tracks stay (`added_by` becomes NULL; from then on only admins can delete them).
  Playlists, follows, likes, history, player state, sessions, import jobs, Spotify imports and unused invites of that
  user are deleted.

---

## 3. Core flow: import by link

### 3.1 Supported input

| Input | Example | Result |
|---|---|---|
| Video | `youtube.com/watch?v=…`, `m.youtube.com/watch?v=…`, `youtu.be/…`, `music.youtube.com/watch?v=…`, `youtube.com/shorts/…`, `youtube.com/live/…`, `youtube.com/embed/…` | 1 track |
| Video with playlist parameter | `watch?v=X&list=Y` | Ask: only this video or the whole playlist? |
| Video with a mix/radio list | `watch?v=X&list=RD…` (list IDs starting with `RD`) | Treated as the video only, no question (mixes are endless and personal) |
| Playlist | `youtube.com/playlist?list=…`, `music.youtube.com/playlist?list=…` | n tracks + a new playlist in the app |

- Scheme optional (`youtube.com/watch?v=…` without `https://` is accepted), `www.` optional, extra parameters (`t=`,
  `si=`, `feature=`, `index=`) are ignored.
- A video ID is exactly 11 characters of `[A-Za-z0-9_-]`. A playlist ID is `[A-Za-z0-9_-]{10,64}`.
- Other URLs are refused with a clear error (`unsupported_url`, text that is no URL at all: `invalid_url`).
- Several links at once (one per line) are allowed; empty lines are ignored; each link gets its own preview and job.
- `playlist?list=RD…` (a mix without a video) is refused with `unsupported_url`.
- A single YouTube Music artist or album link (`music.youtube.com/channel/UC…`, `music.youtube.com/browse/MPREb_…`) opens
  its page in the app (§3.9). The frontend does this; `POST /api/import` still answers `unsupported_url`.

### 3.2 Flow

```
Paste link(s)
  → validate & normalize (extract video ID / playlist ID)                          backend: youtube_url.parse_youtube_url
  → fetch metadata (yt-dlp, no download) → preview in a dialog                      POST /api/import/preview
      (title, artist, duration, cover; playlists: count + list, unavailable entries marked)
  → user confirms (optional: correct title/artist for single videos, pick a target playlist for single videos)
  → per video: duplicate check by YouTube video ID                                  POST /api/import
      ├─ track exists and is not failed → reuse it, download nothing (item status "reused")
      ├─ track exists and failed       → reset the track to pending and queue it again
      └─ new                           → create track (status pending) + queued job item
  → worker: download → post-processing → track is "ready"
  → live progress in the UI (SSE)                                                    GET /api/events
```

- The preview result is cached in memory for 10 minutes (key: kind + ID) so that `POST /api/import` right after the
  preview does not fetch the metadata a second time. On a cache miss `POST /api/import` fetches it again.
- A single video imported with a target playlist is appended to that playlist (only if the user may add to it), also when
  the track is reused.

### 3.3 Download and processing

- **Tool:** `yt-dlp` as a Python library (progress hooks), `ffmpeg`/`ffprobe` as subprocesses.
- **Format:** prefer `bestaudio[ext=m4a]` (AAC, about 128 kbit/s), stored without re-encoding but **remuxed** with
  `-c copy -movflags +faststart` (fast seeking in Safari). If no m4a exists, transcode the best audio to AAC 160 kbit/s
  (`-c:a aac -b:a 160k -movflags +faststart`). Result is always `audio/{first 2 chars of id}/{youtube_id}.m4a`.
  *Reason:* AAC/m4a plays everywhere, including Safari on iOS. Opus/WebM is unreliable there.
- After processing, `ffprobe` fills `codec`, `bitrate` (kbit/s), `duration_s` (rounded) and `file_size`.
- **Cover:** download the highest-resolution thumbnail, crop the centered square, save as JPEG in 600 px and 120 px
  (`covers/{youtube_id}_600.jpg`, `_120.jpg`) with ffmpeg (no Pillow). No thumbnail → `has_cover = false`, the UI shows a
  placeholder.
- **Loudness:** EBU R128 measurement with ffmpeg (`loudnorm=I=-14:print_format=json` analysis pass, read `input_i`).
  Stored: `loudness_lufs` and `gain_db = -14 - loudness_lufs` (negative = track is louder than the target). Playback: §5.
- **Metadata heuristic**, in this order (first rule that yields a value wins, per field):
  1. YouTube Music fields from yt-dlp: `track` → title, `artist` (first entry if comma-separated `artists` list) → artist,
     `album` → album, `release_year` → year.
  2. Split the video title at the first ` - `, ` – ` or ` — ` into `Artist - Title`. Then remove from the title, case
     insensitive: `(Official Video)`, `(Official Music Video)`, `(Official Audio)`, `(Official Lyric Video)`,
     `(Lyric Video)`, `(Lyrics)`, `(Audio)`, `(Visualizer)`, `(Official Visualizer)`, `(Music Video)`, `(Video)`, `[HD]`,
     `[HQ]`, `[4K]`, `(HD)`, `(HQ)`, `(4K)`, `(Remastered)`/`(Remastered YYYY)` stays (it is part of the title), and the
     same words in square brackets. Collapse whitespace.
  3. Fallback: channel name as artist (with a trailing ` - Topic` and `VEVO` suffix removed), video title as title.
  - No album → `album_id = NULL`.
- **Parallelism:** 2 downloads at the same time by default (`MAX_PARALLEL_DOWNLOADS`). Download starts are at least 10 s
  apart (`DOWNLOAD_PAUSE_S`, plus up to 50 % random jitter), across all jobs and retries. This keeps large playlists below
  YouTube's limit for guests of about 300 videos per hour; a waiting item is already `downloading` with progress 0.
  Queued items of single-track jobs (type `video`) are taken before those of playlists, albums and artists, so a large
  import does not block a single song.
- **Errors and retries:** the downloader maps yt-dlp/ffmpeg errors to codes (appendix C). Transient codes
  (`network_error`, `unknown_error`) are retried up to 3 attempts in total, waiting 10 s, then 60 s. Permanent codes
  (`video_private`, `age_restricted`, `geo_blocked`, `video_unavailable`, `members_only`, `live_stream`, `bot_detected`,
  `processing_failed`) fail immediately. A failed track keeps `error_code` and an English `error` detail; the UI shows the
  translated text for the code. The user can retry the job (`POST /api/import/jobs/{id}/retry`), which re-queues its
  failed items with attempts reset.
- **Playlists:** unavailable or private entries (yt-dlp flat entries titled `[Private video]` / `[Deleted video]` or
  with `availability` in `private`, `premium_only`, `subscriber_only`, `needs_auth`) are skipped (item status `skipped`).
  Flat playlist entries carry no YouTube Music fields, so tracks created from them get `needs_metadata = true`; after the
  download the worker runs the metadata heuristic again on the full info and replaces title, artist, album and year,
  then clears the flag. At the end the job shows a report ("48 of 50 imported, 2
  unavailable"). Limit: the first 500 entries per import; the preview says when a playlist was truncated.
- **Restart:** jobs are persisted. On startup items in `downloading`/`processing` go back to `queued` (attempts unchanged)
  and the worker continues.

### 3.4 Track status

`pending` → `downloading` → `processing` → `ready` | `failed`

Only `ready` tracks are playable. All others are shown greyed out with a status label.

### 3.5 Robustness against YouTube changes

- Update yt-dlp on container start (entrypoint: `pip install -U "yt-dlp[default]"` into the app's venv, 60 s timeout, a
  failure is logged and ignored), plus a daily check in the app and an "Update yt-dlp" button in the admin area.
- yt-dlp is imported as a library, so a new version needs a process restart: after a successful update the app sets
  `restart_pending`, stops taking new download items, waits until running items are finished and then exits with code 0.
  Docker (`restart: unless-stopped`) starts it again. The admin page shows "restart pending".
- **Deno** ships in the container as the JavaScript runtime that current yt-dlp versions need for YouTube. The solver
  scripts it runs come from `yt-dlp-ejs`, which must match the yt-dlp version; the extra `yt-dlp[default]` ensures that.
- yt-dlp warnings and errors go to the app log (logger `betterspotify.downloader`).
- The admin can upload a `cookies.txt` (Netscape format, max 1 MB) for age-restricted videos or bot detection; it can be
  removed again. If present, it is passed to yt-dlp as `cookiefile`.
- The admin area shows the yt-dlp version, the time of the last check/update and of the last successful download.

### 3.6 Spotify playlist import

Spotify audio cannot be downloaded (DRM). A Spotify playlist is "cloned" by reading its track list, searching each track
on YouTube Music, letting the user review the matches, and then importing the chosen videos through the normal pipeline
(§3.2–3.3) into a new private playlist.

```
Spotify link or CSV file
  → read the track list (max 500 tracks)                                  POST /api/spotify-imports(/csv)
  → Spotify import, status "searching"; the matcher searches YouTube Music
    for one track after the other (paced) and stores scored candidates     spotify_matcher.SpotifyMatcher
  → status "review": the review page shows every track with all
    candidates and scores; the best one is preselected when its score
    is ≥ 60; the user changes picks, searches again, pastes a link, skips  /import/spotify/:id
  → confirm: new private playlist + one import job (type "playlist")     POST /api/spotify-imports/{id}/confirm
  → worker downloads as usual
```

**Reading the track list** (`spotify.py`):

- **Link:** `open.spotify.com/playlist/{id}` (also with `intl-xx/` or `embed/` in the path, scheme and `www.` optional,
  query ignored) or `spotify:playlist:{id}`; the id is 22 characters `[A-Za-z0-9]`. Other Spotify links (track, album,
  artist) → `unsupported_url`. Only public playlists can be read.
- No Spotify account or API key: the server reads the anonymous web-player token from the public embed page
  `https://open.spotify.com/embed/playlist/{id}` (`__NEXT_DATA__` JSON, `props.pageProps.state.settings.session`:
  `accessToken`, `accessTokenExpirationTimestampMs`), caches it until one minute before it expires, and asks the web
  player's GraphQL endpoint `POST https://api-partner.spotify.com/pathfinder/v2/query` (operation `fetchPlaylist`,
  persisted query hash from `SPOTIFY_PLAYLIST_QUERY_HASH`, `offset 0`, `limit 500`). This is unofficial: when Spotify
  changes it, the import answers `spotify_unavailable` and the hash in the environment can be updated without a release.
  The official Web API is not used: since February 2026 it returns playlist items only for playlists of the logged-in
  Spotify user, with Premium and at most 5 users per app.
- **CSV:** an export file (Exportify, TuneMyMusic, …) with a header row; columns are recognised by name (task 048).
  Needed for private playlists and Liked Songs.
- Per track: Spotify track id (if known), title, all artists, album, year (if known), duration in ms. Local files,
  podcast episodes and unavailable items are left out. More than 500 tracks: the first 500 are used, `truncated` is set.

**Matching** (`matching.py`, `spotify_matcher.py`):

- Query: `"{first artist} - {title}"` with version suffixes (`- 2009 Remaster`, `(Remastered 2011)`, `- Mono`) and
  `feat.` parts removed. The song search of YouTube Music (§3.9) gives up to 8 results (id, title, artists, album,
  duration); regular YouTube videos are never candidates, except as a pasted link. The channel of a result is
  `{first artist} - Topic`, as yt-dlp reports it for the same video.
- Searches run one at a time in the background, at least `SEARCH_PAUSE_S` seconds apart (default 3, plus jitter). A
  search error marks the track `failed` with the download code; the user can search again. While YouTube Music is paused
  (§3.9) the tracks stay `pending`; only a search started by the user fails, with `ytmusic_rate_limited`.
- **Known matches:** when a Spotify track id was confirmed before (`spotify_track_matches`) and that YouTube video is
  still a track in the library, no search runs: the library track is the only candidate, source `known`, score 100.
- **Score 0–100** per candidate, shown with its breakdown:

  | Part | Points | Rule |
  |---|---|---|
  | Title | 0–45 | similarity of the cleaned Spotify title and the candidate's title (after the metadata heuristic §3.3) |
  | Artist | 0–25 | best similarity of any Spotify artist with the candidate's artist; the artist's name in the video title or as channel counts as a match |
  | Duration | 0–20 | ≤ 3 s difference 20, ≥ 20 s difference 0, linear in between; unknown duration 8 |
  | Channel | 0–10 | `… - Topic` channel 10 (official album audio), channel named like a Spotify artist (also `…VEVO`) 8 |
  | Penalty | −25 each | version words in the video title that are not in the Spotify title or album: live, cover, karaoke, instrumental, remix, sped up, slowed, reverb, nightcore, 8d, acoustic, piano, tutorial, reaction, lesson, mashup, extended, 1 hour, 10 hours, loop |

  The total is clamped to 0–100. Labels: ≥ 80 good, 60–79 check, < 60 poor. The best candidate is preselected when it
  scores ≥ 60, otherwise nothing is selected (the track is skipped unless the user picks something).
- **Review actions:** pick another candidate or none; search again (optionally with an edited query); paste a YouTube
  video link (becomes a candidate with source `link`, scored like the others and selected regardless of its score).
- **Confirm** (only in status `review`): a new private playlist named like the Spotify playlist
  (`source_spotify_playlist_id` set) and one import job (`type: "playlist"`, `url` = the Spotify import's `url`) with
  one item per track that has a selection, in Spotify order. Tracks are reused or created as in a YouTube playlist import (§3.2), but new tracks take their
  metadata from Spotify (title, first artist, album, year; `needs_metadata = false`). Every confirmed pick with a Spotify
  track id is stored in `spotify_track_matches` (newest pick wins). Tracks without a selection are not imported.
- A Spotify import can be deleted at any time (only the import record; an already created playlist and job stay).

### 3.7 Replace source

Every user can give any track a new YouTube video (`POST /api/tracks/{id}/source`), e.g. when a Spotify match was wrong.
The track keeps its id, metadata, likes, history and playlist entries; its old audio file and covers are deleted, it
becomes `pending` with the new `youtube_id`, and a normal single-video import job downloads the new video. Refused while
the track is `downloading`/`processing` (`track_busy`) and when another track already has that video (`source_in_use`).
Old queued job items of the track are skipped and its old failed items lose their `track_id`, so neither downloads the
old video again. Stored Spotify matches that pointed to the old video now point to the new one.

### 3.8 iOS shortcut

iOS has no share target for PWAs. Instead, an Apple Shortcut in the share sheet sends the YouTube link to
`POST /api/shortcut/import`. It authenticates with a personal **API token** that the user creates in the settings:

- A token belongs to one user, has a name (1–50 characters) and is shown exactly once, right after it is created. The
  database stores only its HMAC, like session ids (§8). Tokens do not expire; the user deletes them in the settings.
  Changing the password does not delete them.
- A token is valid **only** for `POST /api/shortcut/import`; every other endpoint still needs the session cookie.
- A link to a video (also with a list parameter) imports the video, a link to a playlist imports the playlist, exactly as
  `POST /api/import` does. Spotify links are not supported here (they need the review page).
- The settings page shows step-by-step instructions for building the shortcut (EN + DE).

### 3.9 YouTube Music: search, albums, artists

Everything the app looks up by itself comes from YouTube Music; regular YouTube is used only for links that a user pastes
(§3.1, §3.7, a link in the Spotify review).

**Reading the catalog** (`ytmusic.py`): the anonymous web client's JSON API (`https://music.youtube.com/youtubei/v1/search`
and `/browse`, client `WEB_REMIX`, `hl: "en"`), no account and no key. It is unofficial: when YouTube changes it, calls
answer `ytmusic_unavailable`. Network errors and 5xx are retried twice; the frontend does not retry `ytmusic_*` errors.
Results are cached in memory for 10 minutes.

**Rate limit:** YouTube documents no limit, and all users share the server's IP, so the server limits itself:

- All catalog requests share one limit: bursts of 60, then 4 per second. Requests above it wait. Artist imports leave 12
  requests of the burst to searches and album pages; 200 releases take about 40 s.
- When YouTube blocks a request (429 or the "unusual traffic" page), it is not retried and nothing is requested for 5
  minutes. If the next try is blocked again, the pause doubles, up to 1 hour. Meanwhile everything that is not cached
  answers `ytmusic_rate_limited`; the background searches of Spotify imports wait and go on afterwards.

- **Search:** songs, albums and artists, one filtered request each.
- **Album** (`MPREb_…`): title, artists, year and cover from the album page; the tracks from the album's playlist
  (`OLAK5uy_…`). The album page links the *music video* of a song when there is one, the playlist always has the album
  recording.
- **Artist** (`UC…`): the discography page (`MPAD` + channel id) with all albums, EPs and singles, at most 1000.

**Downloads:**

- A **song** is a normal link import (`POST /api/import` with its `music.youtube.com/watch` link).
- An **album** or an **artist** becomes one import job (`type: "playlist"`, no playlist is created, `playlist_id` null,
  `url` = the YouTube Music page) with one item per track. Unavailable tracks are `skipped`, library tracks `reused`, failed
  ones queued again. An artist import takes the releases the user selected, at most 200 at once; the page preselects all.
- New tracks take title, first artist, album, year and duration from YouTube Music (`needs_metadata = false`) and their
  position on the album (`track_number`). The album belongs to the album's artist, also when a track has another first
  artist. A reused track without an album joins this one; its other metadata stays.
- **No duplicates in an artist import:** albums are taken first, then EPs, then singles. A song of a single is left out when
  a selected album or EP has the same title (compared like in §3.6) with at most 2 s difference in length. Albums and EPs
  stay complete.
- **Equal titles:** the library has one album per artist and title. A second release with the same title adds only its new
  songs, numbered after the first one's. A single or EP named like a selected album becomes `Title (Single)` / `Title (EP)`.

### 3.10 Own music files

Every user can upload music from a device: single files, whole folders, or dropped anywhere on the app.

```
Choose or drop files
  → upload, three at a time, each file as its own request                          POST /api/uploads
  → the server reads the tags; the file waits (up to 7 days) for its import         data/uploads/
  → page with all waiting files: correct details, decide about songs that the
    library already has ("overwrite" or "skip", also for all at once)               /import/files
  → import: one job with an item per file                                           POST /api/uploads/import
  → worker: convert → loudness → cover → track is "ready"
```

- **Formats:** everything ffmpeg reads from a real audio container (`media.UPLOAD_FORMATS`), at most 1 GiB per file. The
  container is recognized by the content. Playlist formats (HLS, concat) are refused, because they could make ffmpeg read other
  files of the server.
- **Audio:** AAC stays as it is (remuxed like §3.3), everything else becomes AAC with 256 kbit/s, at most stereo and 48 kHz. The
  uploaded original is deleted once the track is ready; after a failure it stays for "Try again".
- **Parallelism:** 2 files are converted at the same time by default (`MAX_PARALLEL_UPLOADS`). They have their own slots, so own
  files and downloads (§3.3) never wait for each other.
- **Metadata** from the tags: title, first artist, album, album artist (or "Various Artists" for a compilation), year, track
  and disc number. Without tags the file name is read as `01 - Artist - Title`. The embedded picture becomes the cover.
- **Same file:** `youtube_id` of such a track is made from the SHA-256 of the file (11 characters, because covers, bridges and
  apps expect the form of a YouTube id) and `uploaded` is true. A file that is already in the library is refused with
  `already_in_library`.
- **Same song:** title (compared like in §3.6) and artist (the whole name or the first of several) are equal and the length
  differs by at most 5 s. Such a file is never imported without a decision; until then it keeps waiting. The same holds for the
  second of two waiting files with the same new song, and for a file whose track is being loaded right now.
- **Failed downloads** have no audio to lose: such a track gets the file without a question.
- **Overwrite:** the existing track gets the file as its audio. Id, metadata, cover, likes, history and playlists stay; the cover
  of the file is only used when the track has none, and a missing album (with track number) or year is filled in. Until the new audio is ready the old one stays, also when the
  conversion fails. Queued downloads of the track are skipped and remembered Spotify matches follow, as in §3.7.
- Imported songs belong to the shared library like all others. Only the waiting files are private.

### 3.11 Downloads page: stop, delete, archive

The page only shows what matters now: what needs the user, what is loading, and what ended in the last 24 hours. The rest is
in the archive (`/import/archive`).

- **Needs the user:** an import with `unresolved` > 0, no matter how old. A failed song is unresolved while its track is still
  `failed` (or an own file has not replaced the audio of its track yet). It is settled when another import loaded it, or when
  its track was deleted or got another source.
- **Archive:** the hourly tick (§8) archives imports that ended more than 24 h ago with nothing unresolved, and failed imports
  whose missing songs are all in the library from elsewhere (same song as in §3.10: title, artist, length ± 5 s). By hand: a
  single import, also with unresolved songs, or everything that is done. Trying again takes an import out of the archive.
- **Stop** (`cancel`): queued and downloading items become `skipped` with `error_code` `cancelled`; a running download ends at
  its next progress, a song that is already being converted is finished. When nothing is left to do the import goes to the
  archive at once.
- **Delete** (ended imports only) removes the import and the Spotify import it was made from. Loaded songs always stay.
- **Songs that were never loaded** disappear with "stop" and "delete", from the library and all playlists, and so does the
  playlist that the import created when no song is left in it. They stay (as `failed`) when another import still lists them, when they
  were played before (their source was replaced, §3.7), or when the user may not delete them (§4). When another import relied on a stopped
  one (item `reused`), it loads the song itself.
- Own files (§3.10) that were not imported go with their songs at the next cleanup; the dialog says that they have to be uploaded
  again.
- **Clear archive** deletes all archived imports of the user in the same way.
- A Spotify import and its download are one entry: once imported, the page only shows the job.

---

## 4. Library and data model

Database: **SQLite** (WAL mode, foreign keys on) with **FTS5** for search. The exact schema is in **appendix A**.

- Artists are merged at import by their normalized name (`catalog.normalize_name`: NFKD, strip diacritics, casefold,
  every run of non-alphanumeric characters → one space, trim). Albums are merged by (artist, normalized title). Names of
  only symbols (`!!!`, `÷`) are compared by the casefolded name itself.
- Any user can rename an artist; if the new normalized name belongs to another artist, the API answers `artist_exists`
  and the UI offers to merge. Merging moves all tracks and albums to the target artist (albums with the same normalized
  title are merged as well) and deletes the source artist.
- Artists and albums without tracks are deleted automatically when their last track is deleted or moved.
- **Deleting a track** is allowed for the user who imported it or an admin. The audio file and both covers are deleted,
  the track disappears from all playlists, likes, history and job items (`track_id` → NULL).
- A play counts in `play_history` when at least 30 s **or** 50 % of the track were heard (whichever comes first). The
  client posts it once per play; the server checks the threshold again.
- All timestamps are UTC. The API sends ISO 8601 with `Z`.

### File layout

```
/data/
  betterspotify.db
  audio/{first 2 chars of youtube_id}/{youtube_id}.m4a
  covers/{youtube_id}_600.jpg
  covers/{youtube_id}_120.jpg
  covers/playlist_{id}.jpg     (custom playlist cover, 600 px square)
  uploads/{youtube_id}         (own files until they are processed, §3.10)
  cookies.txt                  (optional)
  backups/betterspotify-YYYY-MM-DD.db
  tmp/                         (download scratch space, emptied on startup)
```

Paths in the database are relative to `DATA_DIR` (`audio/ab/abc…m4a`). `betterspotify.paths` builds them.

**Storage:** about 1 MB per minute. 1,000 tracks ≈ 4 GB, 10,000 tracks ≈ 40 GB.

---

## 5. Playback

- **Streaming:** `GET /api/tracks/{id}/stream` with HTTP range support (seeking) and
  `Cache-Control: private, max-age=31536000, immutable`. The client adds `?v={youtube_id}`, because "Replace source"
  (§3.7) changes the file of a track; the server ignores the parameter. Auth by session cookie.
- **Player functions:** play/pause, previous/next, seek, volume, shuffle, repeat (off / all / one), queue ("Play next",
  "Add to queue", reorder by drag & drop, remove).
- **Previous:** more than 3 s into the track → restart it; otherwise go to the previous track.
- **Context:** clicking a track in a playlist, album, artist, liked songs, all tracks or search results fills the queue
  with that list (only `ready` tracks) and starts at the clicked track, like Spotify. "Play next"/"Add to queue" insert
  without replacing the context.
- **Shuffle:** shuffles the rest of the queue after the current track (Fisher–Yates); turning shuffle off restores the
  original context order, continuing after the current track.
- **End of queue:** repeat off → stop after the last track; repeat all → start again at the first; repeat one → loop the
  current track.
- **Preload the next track** when the current one is ~80 % through (second `<audio>` element with `preload="auto"`), so the
  gap between tracks is short. True gapless is out of scope (§10).
- **Crossfade** (user setting, off by default, 1 to 12 s): the next track fades in while the current one fades out, with equal
  power (`cos`/`sin`) on top of volume and normalization. When the fade begins, the next track becomes the current one
  everywhere (session, history, lock screen); the old one only finishes in the second `<audio>` element. At most a third of
  the shorter track. Only between two different tracks that follow by themselves: not on next/previous, with repeat one or after
  the last track. When the next track is not loaded in time the fade is shorter or missing. Pause, a skip or a transfer ends the
  fade at once. No effect on iOS (one element, fixed volume) and on the speakers of a bridge. Same numbers in
  `player/crossfade.ts` and `Crossfade.kt`.
  **On iOS** there is only one `<audio>` element and no preload: iOS allows `play()` without a tap only on an element that
  was started by a tap before, so a second element would stop the music at the first track change.
- **Pause from outside:** when the system pauses the element (phone call, unplugged headphones, another app), the player
  shows "paused"; when the system resumes it, "playing".
- **Connection loss:** when a track fails to load, the client probes `GET /api/health`. Server not reachable → stay on the
  track and position, show "Waiting for connection…" and continue there once the server answers again. Server reachable →
  the track is broken: skip to the next one, and stop after 3 broken tracks in a row.
- **Media Session API:** title, artist and cover (120 and 600 px) on the lock screen and in the notification;
  play/pause/previous/next/seekto handlers so hardware and headphone buttons work. ±10 s handlers everywhere except on
  iOS, where they would replace the previous/next buttons on the lock screen.
- **Volume normalization** (user setting, on by default): louder tracks are turned down through `audio.volume`:
  `effective = user_volume × 10^(min(gain_db, 0) / 20)`. Quieter tracks are not boosted (`volume` max 1.0).
  ⚠️ On iOS `audio.volume` is read-only, so normalization has no effect there. Web Audio is deliberately not used because
  it can break background playback on iOS.
- **Remember playback state:** queue, current index, position, context, shuffle and repeat are one session per user on
  the server (§5.2). A copy in localStorage is only used for starts without a connection. Playback never starts
  automatically; the restored track is paused at the saved position.
- **Keyboard shortcuts (desktop):** Space (play/pause), ←/→ (±10 s), Shift+←/→ (previous/next track), `/` (focus
  search). Ignored while focus is in an input, textarea or contenteditable.

### 5.1 Offline music

Playlists and "Liked songs" can be downloaded to a device and play there without a connection.

- **What:** a "Download" switch per playlist (own, followed or shared) and for Liked songs. No single tracks or albums. The
  switch belongs to the device, not to the account.
- **Sync:** a download is a live copy: tracks added later are downloaded, removed tracks are deleted from the device
  (unless another downloaded list contains them). The sync runs while the app is open: at app start, when the app becomes
  visible again, when the connection comes back, and when the list changes on its open page. One file at a time. There is
  no download in the background (iOS does not offer it to web apps); only the Android app goes on when it is closed (§5.6).
- **Storage:** Cache Storage, one file per YouTube id. No size limit in the app; the settings show the used space and a
  "Delete all downloads" button. When the device is full, the sync stops with a message; what is already stored stays. The
  browser is asked for persistent storage (`navigator.storage.persist()`) at the first download. If the system deletes
  files anyway, the next sync downloads them again.
- **Playback:** a downloaded track always plays from the device, also online. Without a connection, tracks that are not
  downloaded are greyed out, "Play" queues only downloaded tracks, and next/end-of-track skips over tracks that are not
  downloaded; if none is left, the player waits for the connection (§5).
- **Pages without a connection:** the service worker keeps the last answer of the user, playlist and like requests
  (§6.4), so the library's playlist and liked tabs and downloaded playlists open. Other pages show a "no connection"
  error. Changes (likes, edits, imports) need the connection.
- **Plays without a connection are not counted** in the history.
- **Accounts:** logging out keeps the downloads and deletes the stored API answers. When a different user logs in on the
  device, the downloads are deleted.

### 5.2 Playback devices

Like Spotify Connect: music plays on one device and every other device of the same user shows and controls it. Reasons,
UI texts and acceptance criteria: [docs/playback-devices.md](docs/playback-devices.md).

- **Terms:** a *client* is one open page (`client_id`, new per page load) or the running Android app (one per process, §5.6); a *browser device* is one browser or PWA
  (`device_id` in localStorage, several tabs are one entry in the menu); an *output* is a speaker or sound card behind a
  bridge (§5.3). The *active target* is the client or output that produces sound, at most one per user.
- **No active target:** play on a client makes it the active target. **Another target is active** (playing or paused):
  every control on every client acts on it. **Transfer:** the chosen device continues at the position; paused music stays
  paused; the volume belongs to the device and does not move.
- **Transfer to another client** needs its confirmation: until it answers, the music stays where it is (`pending`). After 5 s
  without an answer the notice is `transfer_failed`. A client that takes the music itself, and speakers, get it at once.
- **Lost:** the page closed, or was not heard of for 45 s (while playing only its reports count). The session pauses at the
  last reported position and has no active target. Paused music is lost without a notice. **Released:** the same after
  10 minutes of pause, without a notice.
- **Online** is a client that answered a ping (§5.4) or reported within the last 45 s; an open connection proves nothing.
  After its stream closed it stays online for 10 s. Browser devices are remembered for 30 days (`devices`) and shown as
  offline with "last online"; logging out or "Remove" in the settings forgets them.
- **The server holds the only valid session** (`player.py`). Every change of it increases `revision`; a change is accepted
  only for the current revision. When the active target goes away while the music is paused, the revision stays. The
  web app runs the queue logic (shuffle, "play next") itself, because it has to work without a connection; for native apps
  `queue_rules.py` does the same on the server (§5.4). Active target, presence and reports are in memory, the app is one process.
- **`seq` and `epoch`** order states: `seq` grows with everything clients can see, also when `revision` stays; `epoch` is new at
  every start of the server. A state with a smaller `seq` of the same epoch, or of an earlier epoch, is dropped.
- **`position_revision`** changes when the position is set on purpose. The active client jumps only when it changes, and the
  server ignores the position of a report that knows an older one, so a late report cannot undo a seek.
- **Reports:** the active client reports every 10 s while playing and right after a start. The answer is the session, which
  repairs missed events.
- **Conflicts:** the client loads the session and runs the user's action once more on it. "Track ended" is dropped when the
  position was moved meanwhile, otherwise repeated.
- **Without a connection** the active client plays on. A remote control becomes local and paused. After reconnecting, a
  playing client claims the session: the most recent user action wins. A paused client takes the server's session, unless
  it changed something offline, nobody else did since, and no other device is active.
- **A browser refuses to start** (`NotAllowedError`): the session pauses with notice `play_blocked`, the target shows
  "Tap to play here".
- **History:** counted by the side that makes the sound. When a play moves to another device after the threshold it is not
  counted there again; before it, the time heard so far counts.

### 5.3 Bridge and speakers

A bridge is a small program (`bridge/`, own package and image) in the home network. It connects **outwards** to the
server, finds speakers and gives them the audio, because the server cannot reach the speakers and the speakers know neither
the login nor Tailscale.

- **Outputs:** `local` (mpv on the bridge, with volume normalization), `cast` (Chromecast and Google Home groups), `sonos`
  (one per room; a grouped room plays in its group and is named "Kitchen + 2"), `dlna` (every other `MediaRenderer`, best
  effort), `snapcast` (one per connected snapclient of `SNAPSERVER`, with volume normalization; grouped ones play in their
  group and are named like Sonos rooms). Every user adds speakers to their own account; the `local` output is added to the owner's automatically. The
  owner can switch off sharing.
- **Audio:** speakers load `http://{LAN_IP}:{HTTP_PORT}/a/{secret}/{track_id}.m4a` from the bridge, which passes the request
  on with its token. The secret is random per loaded track and stops working 15 minutes after the track was replaced. DLNA
  devices that do not list `audio/mp4` get `/a/{secret}/{start_ms}/{track_id}.mp3`, converted while playing (192 kbit/s).
- **Snapcast:** the bridge decodes with ffmpeg and sends PCM at the speed of the music. Every playing speaker gets a stream of
  its own on snapserver (`Stream.AddStream`, `tcp://…&mode=client`: snapserver connects to the bridge), so there is no limit
  on how many play different music at once. The stream is removed on `stop`, on takeover and 30 s after the last track; the
  group then gets its former stream back. Another stream chosen for the group is `taken_over`. After a restart of snapserver
  the stream is created again and the music continues. A pause is
  heard after the `buffer` of snapserver (1 s by default) and 60 ms; the position counts from what is heard, so the bridge
  has to know a changed `buffer` (`SNAPSERVER_BUFFER`). A new track or a jump needs about 0.2 s more.
- **Commands and reports** carry a `play_id`, new for every `load`; reports with an old one are ignored. For 5 s after a
  command (20 s after `load`) a report that contradicts it is ignored too, later it counts as done at the speaker.
- **Reconnect:** the bridge reports what still plays, then sends its list of outputs; the server answers with what differs.
  `player_state` remembers the output and `play_id`, so music on a speaker survives a restart of the server.
- **`ended`** → next ready track; **`error`** → next, after 3 in a row pause (`tracks_failed`); **`taken_over`** or another
  user on the same output → the previous session pauses with notice `taken_over`.
- **Without a connection for 45 s** the bridge stops its outputs.

| Variable | Default | Meaning |
|---|---|---|
| `SERVER_URL` | required | e.g. `https://music.example.ts.net` |
| `BRIDGE_TOKEN` | required | from the settings page |
| `LOCAL_OUTPUT` | empty = off | ALSA device for mpv, e.g. `default`; `null` plays silently (tests) |
| `LOCAL_NAME` | host name | Name of the local output |
| `SNAPSERVER` | empty = off | Snapcast server, `host` or `host:port` of its control port (1705) |
| `SNAPSERVER_BUFFER` | `1000` | `buffer` in `snapserver.conf` in ms |
| `HTTP_PORT` | `8010` | Port from which speakers fetch the audio |
| `LAN_IP` | detected per speaker | Address speakers use, for hosts with several networks |
| `LOG_LEVEL` | `INFO` | |

### 5.4 Realtime sync

Every open app of a user shows the same state, also after sleep, a change of network or a restart of the server. Reasons and
acceptance criteria: [docs/realtime-sync.md](docs/realtime-sync.md).

- **One event stream per app** (SSE, appendix B "Events"), requests for everything else. Its first event `sync` is the complete
  state: session, devices and a version per topic. Everything after it is a change.
- **Topics** (`library`, `playlists`, `likes`, `history`, `me`, `devices`, `jobs`, `spotify_imports`, `uploads`) have a counter per user in
  memory. After a gap the client fetches only the topics whose version changed; after a restart of the server everything.
- **No event is lost silently:** when the queue of a stream is full, the server ends it, and the next `sync` repairs the rest.
- **Ping:** every 20 s. The client answers with `POST /api/events/alive`. That proves that the app runs (§5.2) and tells it
  whether it missed something. The answer to an event also works in background tabs, whose timers browsers slow down.
- **Client rules** (`events/stream.ts`): 40 s of silence → connect again. Page visible, focused, or another network → answer at
  once, or connect again when the last event is older than 40 s. 410, no answer within 5 s, or news that do not arrive within
  1 s → connect again. After errors with growing pauses (1–15 s).
- **Refetching:** 0.5 s after a change; while changes keep coming (an import) at most every 2 s. What failed or came from the
  cache of the service worker is fetched again with the next ping. Reads end after 30 s, player requests after 10 s, because a
  request on a dead connection would never end.
- **Streams end with their login:** logout, removed session, changed password, deleted user, changed role.
- **Native apps** log in with `POST /api/auth/app-login` and send the token as `Authorization: Bearer`. They change the queue with
  `POST /api/player/command`. `shared/queue-cases.json` describes the rules; `player/store.ts`, `queue_rules.py` and, for
  the steps it takes by itself, the Android app run the same cases. The desktop app loads the web app from the server and
  needs nothing special (§5.5). The Android app uses neither the login nor the commands, see §5.6.

### 5.5 Desktop app

`desktop/` is an Electron shell for Linux around the web app of the server. Player, login and sync are those of the web app;
`player/engine.ts` and `player/mediaSession.ts` know nothing about the shell.

- **Server:** the first start asks for the address (without a protocol first `https`, then `http`) and checks `/api/health`.
  When the server does not answer, or a proxy in front of it answers with 5xx, a page of the shell says so and tries again
  every 5 s. Pages with a service worker start offline instead.
- **Media keys, GNOME and KDE controls:** Chromium passes the media session on to MPRIS.
- **Closing the window** only hides it; the music goes on and the computer stays selectable as a device (§5.2). The app ends
  with "Quit" in the tray or Ctrl+Q and then gives up its device at once.
- **Tray:** current track, play/pause, next, previous, open, quit. It controls the active device, like the player bar.
- **One instance:** starting the app again shows the window of the running one.
- **Autostart:** off by default, an entry in `~/.config/autostart` that starts the app without a window. Music may start without
  a click before (`autoplayPolicy`), so another device can hand it over right after the login.
- **Interface to the web app:** `window.betterspotifyDesktop` (`desktop/src/preload.cts`, mirrored in
  `frontend/src/desktop/shell.ts`). It exists only on pages of the server, and the main process checks the sender of every
  message. Server and shell are updated separately, so it is only ever extended.
- Links to other sites open in the browser. Of the permissions a page can ask for, only writing to the clipboard, full
  screen and persistent storage are granted.

### 5.6 Android app

`android/` is a Kotlin app: a WebView with the web app of the server, and Media3 for everything that has to work while the page
sleeps. Android slows the JavaScript of a hidden page down or stops it, so the page is only in charge while it is visible.

- **Player:** the app has one ExoPlayer in a `MediaSessionService` (notification, lock screen, headphones, audio focus). The page gets
  `NativeEngine` instead of `AudioEngine`: it sends the **whole queue** and keeps store and player the same. The app changes
  tracks, repeats, applies volume, normalization and crossfade and handles connection loss (§5) by itself; the page follows. Whatever
  reorders the queue (shuffle, "play next") stays in `player/store.ts`.
- **Crossfade:** the app has a second ExoPlayer. It loads the next track ahead, and when the fade begins the two change places,
  also in the `MediaSession`; only the current one has the audio focus.
- **Bridge between page and app:** `betterspotifyBridge` (`WebViewCompat.addWebMessageListener`) and the start script
  `betterspotifyApp` are bound to the origin of the server; only its main frame sees them. The page picks the highest
  common protocol version (`hello`); without one it plays like in a browser, and the settings say that the app does not fit.
  Messages: `web/Protocol.kt` and `native/app.ts`, examples that both test: `shared/app-messages.json`. Every `player` message has
  a number that comes back as `ack`; the page drops events that do not know its last message yet.
- **Who talks to the server:** exactly one side, always with the same `client_id` (one per process). Visible: `player/session.ts`.
  Hidden: `suspend` → the page closes its event stream and hands over what it knows, `BackgroundSession.kt` opens a stream,
  reports every 10 s, sends track changes and buttons and does what other devices ask for. Visible again: `resume` with the
  state of the player; if something could not be sent (`unsent`), the page claims the session as after an offline phase (§5.2).
  After 10 minutes of pause the app lets go and the notification disappears.
- **The page may go at any time** (swiped away, memory, a new version): the music plays on, and the next page takes over
  what plays. A paused player ends when the app is swiped away.
- **Another device takes the music** while the app is hidden: it pauses but keeps the notification for 10 minutes; "play" there
  brings the music back.
- **Downloads:** `offline/files.ts` hands the complete list of wanted tracks to the app. WorkManager loads them, also when the
  app is closed or the phone was restarted, and waits for the network. The files are in the private storage of the app; the
  lists themselves are only refreshed while the page is open.
- **History:** the app counts, by the time the sound was on (`PlayCounter.kt`); `player/history.ts` does nothing there.
- **Login:** the page logs in as in a browser. The app reads the session cookie from the WebView and sends it, with the
  `Origin` of the server, only to that server. No redirects are followed.
- **Also:** share target for text, file chooser, links to other sites open outside, the back gesture closes what is on top,
  "Change server" in Settings → Offline. The address may be plain `http` for a server in the home network.

---

## 6. User interface

### 6.1 Layout

Responsive at the 768 px breakpoint (Tailwind `md`):
- **Desktop:** sidebar on the left (Home, Library, then Liked songs and the user's playlists with a "New playlist" button;
  icons only below 1024 px), content in the middle with a bar on top (back, search field, downloads, account), and the player
  floating above the content (cover, title/artist, controls, seek bar, volume, device, queue). The cover opens the full-screen
  player, here with the cover next to the controls.
- **Mobile:** floating tab bar at the bottom (Home, Search, Library), mini player above it; tapping the mini player or swiping it
  up opens the full-screen player (large cover, like, seek bar, controls, shuffle/repeat, device, queue); swiping down, the
  close button or following a link closes it. The bar on top shows the app name or "back", downloads and the account; the search
  field stands only on the search page.
- **Downloads button:** the number of tracks that are still loading, and a dot while a Spotify import or uploaded files wait for a review or an
  import has unresolved songs (§3.11).
- **Panel** next to the content (bottom sheet below 768 px) with two tabs. **Next up:** current track, then the queue: play,
  reorder, remove, clear. **Devices**, see below. Escape closes the panel before the full-screen player.
- **Devices** (§5.2): the device button names the device that plays ("This device" otherwise) and opens the devices panel
  with the active device and its volume, "This device", other browsers and apps and the user's speakers. Unreachable ones are
  greyed out ("Last online 5 minutes ago", speakers "Not reachable"). While another device is active the button has the
  accent color; it shows the name of the asked device while a transfer waits for its confirmation ("Connecting…").
- **Artist names are links** to the artist page wherever the artist is known: track lists, cards, player, queue and menus; for
  YouTube Music results to the artist there. Names in import reviews are plain text, the artist may not exist yet.
- The seek slider seeks when it is released.
- Brightness follows the system, color the current cover (§6.5); both can be fixed in the settings.
- **Touch devices** (`hover: none`): one tap on a track row plays it (with a mouse: double click or the play button). Below
  768 px the track list hides the number, album and like columns; "added" only shows from 1536 px.
- **Safe areas:** the installed app draws under the status bar and the home indicator (`viewport-fit=cover`), so the
  layout, the full-screen player, the queue and toasts keep the `safe-area-inset` distances. The area behind the status
  bar is always dark, because iOS draws white status text there.
- Without a connection to the server a slim banner says so.

### 6.2 Areas

| Area | Content |
|---|---|
| **Home** | The loaded track to go on with (wide windows) or shortcuts to Liked songs and 5 playlists (phones); "Haven't heard in a while" (see below), recently added (ready tracks of all users, 20), recently played (distinct tracks, last 6 of 20) |
| **Search** | One field for everything (`/search?q=`; on other pages typing opens the search). Library first (debounced 200 ms): tracks (FTS5: title, artist, album), artists, albums and playlists the user can see, also with typos (§6.6); below it YouTube Music (300 ms later, §3.9): songs with a download button, artists, albums. Filter: all, tracks, albums, artists, playlists. **Links** (YouTube, Spotify playlist) show their preview and can be imported right there; a YouTube Music artist or album link opens its page. Empty field: the last 8 searches of this browser |
| **YouTube Music album** (`/ytmusic/albums/:id`) | Cover, artists, year, track list with a download button per song, "Download album"; tracks in the library are marked |
| **YouTube Music artist** (`/ytmusic/artists/:id`) | All albums, EPs and singles with checkboxes (preselected), "Download selection" |
| **Library** | Tabs: Playlists (with Liked songs first and a filter "On this device") · Tracks · Albums · Artists; "New" (playlist, links, own files, Spotify CSV); Liked songs (`/library/liked`) looks like a playlist; sortable and filterable (text filter on the loaded list; Tracks: server-side sort, "Added by me" filter, status filter) |
| **Playlist view** | Cover (2×2 collage of the first 4 distinct covers, or custom image), play, shuffle, follow (for others' shared playlists), reorder tracks by drag & drop, sharing settings, edit name/description/cover |
| **Artist / album** | Tracks, total duration, play, shuffle, search for more on YouTube Music; artist: above the tracks one row each for albums, singles (releases with one track in the library) and albums of other artists the artist appears on, newest first, empty rows hidden; rename, merge |
| **Downloads** (`/import`) | "Needs you" (uploaded files and Spotify imports to review, imports with missing songs and their reasons: try again, archive, delete), "Loading" (live progress, stop), "Done" (last 24 h, "Archive all"), link to the archive (§3.11); "Add" (playlist, links, own files, Spotify CSV). With `?add=1` or `?url=` a form for YouTube **and Spotify playlist** links with preview (also: Ctrl+V anywhere in the app outside text fields) |
| **Archive** (`/import/archive`) | Archived imports, newest first, with details, try again and delete; "Clear archive" |
| **Own music** (`/import/files`) | Choose files or a folder, progress of the upload with cancel and "Try again"; "Already in the library" with "Overwrite" / "Skip" per song and for all; "New songs"; every file can be corrected or removed; "Import songs" |
| **Spotify review** (`/import/spotify/:id`) | Header with cover, name, search progress, truncation hint; filter "All" / "Needs attention" (no selection or score < 80); per Spotify track: title, artists, album, duration, the selected candidate with score label; expand to see all candidates with score breakdown, open on YouTube, pick one or "Don't import", search again with an editable query, paste a YouTube link; "Import N tracks" button (disabled while searching, gone once imported), delete |
| **Track context menu** | Play next, add to queue, add to playlist, like/unlike, edit metadata, replace source (§3.7), go to artist/album, open on YouTube, delete (if allowed) |
| **Settings** (`/settings/:section`) | Appearance (brightness, color, language), playback (volume normalization, crossfade), devices (in the desktop app autostart and server, §5.5; name of this device, own devices with remove, speakers, bridges; §5.3), offline (downloads on this device §5.1, installing the app), account (log out, password, active sessions, API tokens and the iOS shortcut §3.8); admins also have the tab Admin |
| **Admin** (`/admin`) | Users (role, delete) and invites (create, copy link, revoke), storage usage, jobs of all users, yt-dlp version and update, cookies.txt, server config (read only), last backup |

**"Haven't heard in a while"** (per user): tracks the user played at least 3 times or liked, whose last play by that user
is more than 30 days ago (liked but never played also qualifies if liked more than 30 days ago). Up to 20 tracks, random
order that stays the same for one UTC day (seed: user id + date).

**Discovering shared playlists:** Library → Playlists shows the user's own and followed playlists, and below them a
section "Shared by others" with shared/collaborative playlists of other users that are not followed yet. Search finds
them as well.

### 6.3 Language

UI in **English and German**. Default from the browser language (`de*` → German, otherwise English), overridable in the
settings (stored on the server per user and in localStorage). Every feature keeps its own messages next to its code with
`defineMessages` from `frontend/src/i18n` (TypeScript enforces that both languages have the same keys). API errors are
translated by their `code` (`frontend/src/i18n/errors.ts`, all codes of appendix C). Durations as `m:ss` / `h:mm:ss`,
dates with `Intl.DateTimeFormat` in the UI language. Code, comments, logs, API messages and docs are English.

### 6.4 PWA

- Web app manifest (name "betterspotify", dark theme color that follows the hue), icons (192, 512, maskable 512, apple-touch-icon) and a
  service worker (vite-plugin-pwa, Workbox `generateSW`), so the app is installable and the app shell starts offline.
- **Runtime caching** (`frontend/pwaCaching.ts`): `/offline/audio/{youtube_id}.m4a` is served only from the download cache,
  with range support (§5.1; the path does not exist on the server); covers stale-while-revalidate; the GET answers of
  `/api/auth/me`, `/api/auth/status`, `/api/playlists`, `/api/playlists/{id}` and `/api/likes` network first (5 s
  timeout), cache only without a connection. Everything else under `/api/*` is network only.
- **HTTPS is required:** service worker and installation only work over HTTPS (exception: localhost). See §8.
- **Share target (Android):** "Share → betterspotify" from the YouTube app opens `/share?title=…&text=…&url=…` (GET).
  The page takes the first YouTube URL found in `url`, then `text`, then `title`, and opens the import dialog with it.
  iOS has no share target for PWAs; there it is copy & paste or the shortcut (§3.8).

### 6.5 Look

The design system for all apps is [docs/design.md](docs/design.md): colors, type, shapes, motion and interaction rules.

- **Color:** `users.color` is `cover` (default) or one of six fixed colors. With `cover` the app takes hue and saturation of the
  current cover. The server measures them once when it makes the cover (`cover_color.py`: strongest hue of the 120 px cover in
  OKLab); covers from before are measured by the scheduler. Gray covers give a gray app.
- **Brightness:** `system` (default), `dark` or `light`.
- Both belong to the account and change live on all devices. The browser remembers the last look for the first paint.

### 6.6 Typos in the search

The library search and the text filters of the library find entries despite typos. The rules are in `fuzzy.py` and
`frontend/src/lib/fuzzy.ts`; both run the cases of `shared/search-cases.json`.

- **Exact hits first** (FTS, parts of names). The search fills up with similar hits; `GET /api/tracks` and the filters
  use them only when nothing matches exactly. Next to exact hits only words from 6 letters may have a typo, and only one.
- **Word by word:** every searched word has to be in title, artist or album, in any order. From three words on one may
  be missing. Filler words (`the`, `and`, `feat`, `official`, …) may always be missing.
- **Typos per word:** none up to 2 letters and in numbers, one up to 6, one and a half up to 9, two from 10. A wrong,
  missing, additional or swapped letter is one typo; a doubled letter and letters that sound alike (c/k, i/y, d/t, …)
  are half a typo. From 5 letters on this also works while the word is not complete.
- **Spaces and signs:** `daftpunk`, `straßen bande`, `dont` and `acdc` find their spelling with or without spaces and
  signs. Parts of words count from 4 letters (`bande` finds "Strassenbande").
- The closest hits come first; hits much further away than the best one are left out.
- Albums are also found with the name of their artist, but the name alone does not list all albums.

---

## 7. Technology

| Layer | Choice |
|---|---|
| Backend | **Python 3.12 + FastAPI** (sync endpoints; SQLAlchemy sessions per request) |
| DB | **SQLite** + SQLAlchemy 2 + Alembic (migrations run automatically on startup) |
| Jobs | Own asyncio worker in the same process, blocking work (yt-dlp, ffmpeg) in threads (`asyncio.to_thread`); jobs persisted in the DB. No Redis/Celery |
| Live updates | Server-Sent Events (`fastapi.sse.EventSourceResponse`), in-process event bus |
| Frontend | **React 19 + TypeScript + Vite**, TanStack Query (server state), Zustand (player state), Tailwind 4, react-router, dnd-kit (drag & drop), lucide-react (icons) |
| PWA | vite-plugin-pwa (Workbox) |
| Media | ffmpeg/ffprobe, Deno (for yt-dlp) |
| Delivery | **One Docker image** (multi-arch: linux/amd64 and linux/arm64); the backend also serves the built frontend. `docker compose up` and done |
| Tests | Backend: pytest (no network; YouTube is replaced by a fake downloader, audio by ffmpeg-generated test tones), ruff, mypy. Frontend: vitest (+ Testing Library for components), `tsc` |

The dependency lists in `backend/pyproject.toml` and `frontend/package.json` are final; tasks do not add dependencies.

### 7.1 Backend modules (`backend/src/betterspotify/`)

| Module | Content |
|---|---|
| `main.py` | App factory; includes every `api/*.py` module that defines `router` automatically; lifespan hooks |
| `config.py`, `db.py`, `errors.py`, `logging_setup.py`, `migrate.py`, `paths.py` | Infrastructure (skeleton) |
| `models.py` | ORM models (appendix A), `utcnow()` |
| `schemas.py` | Shared Pydantic output models (`UserRef`, `TrackOut`, …) and the `UtcDateTime` type |
| `security.py` | Password hashing, sessions, `current_user` / `require_admin` dependencies, API tokens (`token_user`) |
| `ratelimit.py`, `middleware.py` | Login rate limit, Origin check |
| `youtube_url.py` | Parse/normalize YouTube links |
| `metadata.py` | Metadata heuristic |
| `fuzzy.py` | Name normalization and typo-tolerant matching for the search (§6.6), pure functions |
| `catalog.py` | Artist/album get-or-create, FTS index, cleanup of empty artists/albums |
| `media.py` | ffmpeg/ffprobe wrappers (remux/transcode, probe, loudness, cover) |
| `downloader.py` | `Downloader` protocol, `YtDlpDownloader`, `DownloadError` with error code |
| `importer.py` | Preview, job creation, preview cache |
| `ytmusic.py` | YouTube Music catalog client (§3.9): search, albums, artists |
| `ytmusic_import.py` | Album and artist imports: which tracks, job creation |
| `jobs.py` | Stop, delete and archive import jobs (§3.11) |
| `uploads.py` | Own music files (§3.10): tags, songs that are already there, job creation, cleanup |
| `spotify.py` | Spotify link parser, web-player client (`SpotifyClient` protocol), CSV parser (§3.6) |
| `matching.py` | Text normalization, search query and candidate score (§3.6), pure functions |
| `spotify_import.py` | Spotify imports: creation, output models, candidate search, review actions, confirm |
| `player.py` | Player sessions, presence and active target (§5.2) |
| `outputs.py` | Outputs behind bridges: commands, reports, next track, history (§5.3) |
| `spotify_matcher.py` | Background loop that searches the pending tracks of Spotify imports |
| `worker.py` | Download worker, retries, restart recovery |
| `events.py` | In-process event bus for SSE, versions of the topics (§5.4) |
| `cover_color.py` | Color of a cover (§6.5) |
| `queue_rules.py` | Queue commands of native apps (§5.4), pure functions |
| `playlists.py` | Playlist permission rules and track ordering |
| `ytdlp_admin.py`, `scheduler.py`, `backup.py`, `home.py` | yt-dlp update/restart, daily background loops, backups, home rows |
| `api/*.py` | One router per area (auth, imports, uploads, spotify_imports, ytmusic, events, tracks, covers, artists, albums, search, playlists, likes, history, player, devices, bridge, me, tokens, shortcut, invites, users, admin, home) |

The bridge is an own package in `bridge/` (`src/betterspotify_bridge/`): `bridge.py` (connection to the server),
`channel.py` (commands and reports of one output), `audio.py` (HTTP server for the speakers), `discovery.py`,
`outputs/` (one driver per kind). Its dependencies (`httpx`, `PyChromecast`, `soco`, `async-upnp-client`; system: `mpv`,
`ffmpeg`) belong only there.

The desktop app is an own package in `desktop/` (§5.5): `src/main.ts` (window, instance, messages), `server.ts`, `tray.ts`,
`menu.ts`, `autostart.ts`, `settings.ts`, `preload.cts`, and `pages/` for the page that asks for the server.

The Android app is an own Gradle project in `android/` (`app/src/main/kotlin/app/betterspotify/`): `player/` (`PlayerCore`,
`QueueRules`, `PlayCounter`, `SessionPlayer`, `PlaybackService`), `session/` (`BackgroundSession`, `SessionApi`), `offline/`
(`OfflineFiles`, `Downloads`), `web/` (`WebBridge`, `Protocol`, `PageClient`), `net/Api.kt`, `App.kt`, `MainActivity.kt`.

### 7.2 Frontend structure (`frontend/src/`)

| Path | Content |
|---|---|
| `lib/api.ts`, `lib/types.ts` | fetch wrapper; TypeScript types mirroring appendix B (skeleton) |
| `lib/format.ts`, `lib/youtube.ts`, `lib/spotify.ts` | Duration/date formatting; "looks like a YouTube / Spotify link" detection |
| `i18n/` | `defineMessages`/`useT`, locale store, `errors.ts` (skeleton) |
| `auth/` | `useMe`, auth gate, setup/login/register pages |
| `theme/` | Brightness and color of the app (§6.5): `appearance.ts` sets `--hue` and `--tint`, all colors in `index.css` follow |
| `layout/` | App layout, sidebar, top bar, mobile tab bar |
| `ui/` | Shared components: buttons, chips, cover cards, page heads, dialog, menu, toast, logo |
| `player/` | Zustand store, audio engine, player bar, mini and full-screen player, side panel (queue, devices), media session, shortcuts, persistence; `session.ts` (connection to the player session, §5.2) |
| `desktop/` | Connection to the desktop app (§5.5) |
| `events/` | `stream.ts` (keeps the event stream alive, §5.4), `topics.ts` (versions, queries of a topic), `refetch.ts`, `useServerEvents` |
| `offline/` | Downloads on the device: files, store, sync, download switch, settings section (§5.1); `nativeFiles.ts` for the Android app |
| `native/` | Connection to the Android app (§5.6): `app.ts` (protocol, `nativeApp`), `back.ts`; the player side is `player/nativeEngine.ts` |
| `lib/connection.ts`, `lib/platform.ts`, `lib/device.ts` | Is the server reachable (probe `/api/health`); iOS and touch detection; client id, device id and name |
| `import/`, `tracks/`, `library/`, `playlists/`, `artists/`, `albums/`, `search/`, `ytmusic/`, `home/`, `settings/`, `admin/` | Feature pages and components |
| `routes.tsx` | Route table |

Routes: `/` home, `/search`, `/library/:tab?` (`playlists`, `liked`, `artists`, `albums`, `tracks`), `/playlists/:id`,
`/artists/:id`, `/albums/:id`, `/ytmusic/albums/:id`, `/ytmusic/artists/:id`, `/import`, `/import/archive`, `/import/files`, `/import/spotify/:id`, `/settings/:section?`, `/admin`, `/setup`, `/login`,
`/register?token=…`, `/share`.

---

## 8. Operations and security

- **Deployment:** `compose.yaml` with one service, a volume for `/data`, `restart: unless-stopped`, port bound to
  `127.0.0.1:8000`. Configuration by environment variables:

  | Variable | Default | Meaning |
  |---|---|---|
  | `DATA_DIR` | `./data` (image: `/data`) | Database, audio, covers, backups |
  | `MAX_PARALLEL_DOWNLOADS` | `2` | Parallel download items |
  | `MAX_PARALLEL_UPLOADS` | `2` | Own files (§3.10) converted at the same time, besides the downloads |
  | `DOWNLOAD_PAUSE_S` | `10` | Minimum seconds between two download starts, `0` = no pause |
  | `SEARCH_PAUSE_S` | `3` | Minimum seconds between two YouTube searches of the Spotify matcher, `0` = no pause |
  | `SPOTIFY_PLAYLIST_QUERY_HASH` | current web-player hash (in `config.py`) | Persisted query hash of the web player's `fetchPlaylist` operation (§3.6); update it when Spotify imports fail with `spotify_unavailable` |
  | `PUBLIC_URL` | `http://localhost:8000` | URL users open; Origin check; `https://` → Secure cookies |
  | `SESSION_SECRET` | dev value | HMAC key for session ids; the app refuses to start with the dev value when `PUBLIC_URL` is https |
  | `FRONTEND_DIST` | unset (image: `/app/frontend`) | Built SPA to serve |
  | `LOG_LEVEL` | `INFO` | |

- **HTTPS access: Tailscale.** Nothing is exposed to the internet; on the host `tailscale serve --bg 8000` provides a valid
  certificate (`https://<host>.<tailnet>.ts.net`). Friends need access to the tailnet. The README documents this; no
  reverse-proxy setup is shipped.
- **Auth:** passwords with argon2id (`argon2-cffi` defaults). Session cookie `bs_session` (`HttpOnly`, `Secure` when
  `PUBLIC_URL` is https, `SameSite=Lax`, `Path=/`), 30 days sliding: each authenticated request moves `expires_at` to now +
  30 days (written at most once per hour). The cookie holds a random token (32 bytes, URL-safe); the database stores only
  `HMAC-SHA256(SESSION_SECRET, token)` as the session id. Usernames: 3–32 characters `[A-Za-z0-9_.-]`, unique
  case-insensitively. Passwords: at least 8 characters. Changing the password ends all other sessions.
- **Rate limit** on login, setup and register: 5 attempts per minute per client IP (in memory, sliding window; behind
  Tailscale the IP comes from `X-Forwarded-For`, uvicorn runs with `proxy_headers`). Exceeded → 429 `rate_limited`.
- **CSRF:** SameSite=Lax plus an Origin check: every request with a method other than GET/HEAD/OPTIONS must carry an
  `Origin` header equal to the origin of `PUBLIC_URL`, otherwise 403 `bad_origin`. (Requests without Origin are refused
  too.) Only exceptions: `POST /api/shortcut/import` and everything below `/api/bridge/`, which ignore cookies and accept
  only an `Authorization` header; `POST /api/auth/app-login`, which sets no cookie; every request with a bearer token.
- **API tokens** (§3.8): `bs_` + 32 random bytes URL-safe, sent as `Authorization: Bearer …`; the database stores only
  `HMAC-SHA256(SESSION_SECRET, token)`.
- **App tokens** (§5.4): `ba_` + 32 random bytes URL-safe. The same kind of login as the cookie (30 days sliding, listed and
  removable in the settings), sent as `Authorization: Bearer …` to all user endpoints. With a bearer token cookies are ignored
  and no `Origin` is needed, because a foreign web page cannot send this header.
- **Bridge tokens** (§5.3): `bb_` + 32 random bytes URL-safe, stored the same way. They open only `/api/bridge/`.
- **Restart:** event streams never end by themselves, so the server closes open connections 5 s after SIGTERM.
- All API, stream and cover endpoints require login, except `GET /api/health`, `GET /api/auth/status`,
  `POST /api/auth/setup`, `POST /api/auth/login`, `GET /api/auth/invite/{token}`, `POST /api/auth/register`.
- **Backup:** daily SQLite snapshot (`VACUUM INTO`) to `/data/backups/betterspotify-YYYY-MM-DD.db`; the 7 newest are kept.
  Audio files are not backed up: downloads can be loaded again, own files (§3.10) only from the user's own copy.
- **Background loops** (`scheduler.py`, only when `run_background_tasks` is on): worker; Spotify matcher; hourly tick that runs the backup
  and the yt-dlp check when the last one is older than 24 h; expired sessions, invites and outputs that nobody added and no bridge has seen for 30 days and uploaded files that nobody imported for 7 days are deleted and
  finished imports archived (§3.11) in the same tick; the player check every 5 s (§5.2 "lost" and "released").
- **Logs:** structured JSON on stdout.

### Legal note

Downloading YouTube content violates YouTube's terms of service and can be relevant under copyright law depending on the
content. The app is meant exclusively for private use in a closed circle and must not be made publicly accessible.

---

## 9. Milestones

The tasks in [tasks/](tasks/README.md) implement these milestones; each task names its milestone.

**M1: Skeleton & import (MVP)**: setup flow, login, one admin account; import single video links (download, cover,
metadata, loudness); job queue with live progress; list of all tracks, simple player (play/pause/seek/previous/next),
Media Session; Docker image and compose file.

**M2: Spotify feel**: playlists (create, edit, reorder), likes, history; playlist import from YouTube; artist and album
views, search (FTS5); queue, shuffle, repeat, remembered playback state; edit metadata, merge artists; mobile layout with
full-screen player.

**M3: Multi-user & PWA**: invites, roles, shared and collaborative playlists; PWA (installable, share target on Android);
admin area (storage, yt-dlp update, cookies); backups, home page rows; settings.

**M4: Spotify playlists**: Spotify playlist import by link or CSV, YouTube matching with scores, review page, confirm
into a new playlist; replace the YouTube source of a track.

**M5: Phones**: iOS playback fixes, connection loss, safe areas, touch track list; offline playlists and liked songs;
API tokens and iOS shortcut.

**M7: Playback devices**: one session per user that all devices show and control; bridge for a local output, Chromecast,
Sonos and DLNA.

**M8: Realtime sync**: state that is always complete and current on all devices, known devices, confirmed transfer, live playlists,
likes, history and settings; login and queue commands for native apps.

**M9: Android app**: WebView with a Media3 player that works without the page, downloads with the app closed (§5.6).

---

## 10. Later (out of scope)

True gapless · crossfade on iOS and speakers · volume normalization on iOS (needs a second, quieter file per loud track) · counting plays
made offline · downloading single tracks and albums · desktop app for Windows and macOS ·
lyrics (LRCLIB) · splitting long mixes by chapters · subscribing to YouTube playlists ·
MusicBrainz enrichment · per-user statistics · Subsonic API.

---

## 11. Decisions

Resolved on 2026-12-20 (questions of draft v0.1 §11 and gaps found while splitting into tasks):

| # | Question | Decision |
|---|---|---|
| 1 | Stack | Python/FastAPI + React/TypeScript |
| 2 | External access | Tailscale (`tailscale serve`), no reverse proxy shipped |
| 3 | Audio format | AAC/m4a (iOS compatible) |
| 4 | Shared library | Everyone sees everything; "Added by me" filter in All tracks |
| 5 | Metadata edit rights | Every user may edit metadata of any track; deleting stays importer + admin |
| 6 | Server hardware | Multi-arch image (amd64 + arm64) |
| 7 | Name | betterspotify (DB file `betterspotify.db`, PWA name "betterspotify") |
| 8 | UI language | English + German with a small i18n layer, switch in settings |
| 9 | "Save" a shared playlist | Follow (stays in sync), not copy |
| 10 | Collaborative playlists | Collaborators add, remove tracks they added, reorder; owner does everything |
| 11 | "Haven't heard in a while" | Played ≥ 3× or liked, last play > 30 days ago, 20 tracks, daily random order |
| 12 | Deleting a user | Tracks stay (added_by NULL), personal data is deleted |
| 13 | Duplicates in a playlist | Not allowed; adding a track that is already in the playlist is skipped and counted |
| 14 | Mix lists (`list=RD…`) | Treated as single video |
| 15 | Retries | Only transient errors are retried (3 attempts, 10 s / 60 s); permanent errors fail at once |
| 16 | yt-dlp update | In-place pip upgrade, then graceful self-restart via Docker restart policy |
| 17 | Player state conflicts | Replaced by 37–48: one session on the server with a revision |
| 18 | Album covers | No own file: an album shows the cover of its first ready track with a cover (by `added_at`) |
| 19 | Album track order | By `track_number` (known for tracks from YouTube Music albums, §3.9), then the others by `added_at` ascending |
| 20 | Invites | Always create role `user`; admin can promote |
| 21 | Deleting a pending/busy track | `pending` may be deleted (its queued job items become `skipped`); `downloading`/`processing` → 409 `track_busy` |
| 22 | Metadata of playlist entries | Re-derived from the full info after download (`needs_metadata`) |
| 23 | Spotify source | Link via the web player's anonymous token + `fetchPlaylist` (no account, public playlists) and CSV upload (private playlists, Liked Songs); not the official Web API (Feb 2026 limits) |
| 24 | YouTube search | Replaced by 49: free search, but only on YouTube Music |
| 25 | Match review | Search everything first, then review: all candidates with score and breakdown; best one preselected at score ≥ 60; download only after confirm |
| 26 | Score | Title 45 + artist 25 + duration 20 + channel 10 − 25 per unwanted version word, clamped 0–100; ≥ 80 good, 60–79 check, < 60 poor |
| 27 | Replace source | Any user may replace the YouTube video of any track (like metadata edits); track id, metadata, likes, playlists stay |
| 28 | Spotify scope | Playlists only (no albums, artists, single tracks); max 500 tracks like YouTube playlists; no re-sync later |
| 29 | Spotify metadata | New tracks from a Spotify import take title, first artist, album and year from Spotify (`needs_metadata = false`) |
| 30 | Remembered matches | Confirmed picks are stored per Spotify track id and reused without a search while the library track exists |
| 31 | iPhone support | Improve the PWA; no native app (free signing expires every 7 days, a developer account costs 99 $/year) |
| 32 | Offline scope | Playlists and Liked songs by switch, kept in sync; no automatic downloads, no single tracks or albums |
| 33 | Offline storage limit | None; show usage, stop with a message when the device is full |
| 34 | Normalization on iOS | Not now (doubles the storage of loud tracks) |
| 35 | Sharing on iOS | Apple Shortcut with a personal API token that can only import |
| 36 | Downloads at logout | Stay on the device; deleted when a different user logs in |
| 37 | Playback targets | Browser/PWA, own player (Raspberry Pi, mini PC), Chromecast/Google, Sonos, DLNA, Snapcast |
| 38 | Tapping a track while another device is active | The active device plays it; one active device per user, all others are remote controls |
| 39 | Active device disappears | Pause, keep queue and position; the next play happens where the user taps |
| 40 | Who sees a device | Only the user it belongs to |
| 41 | How a speaker gets into an account | Every user adds found speakers; the same speaker may be in several accounts, whoever starts last takes it over |
| 42 | Network | The server is not in the network of the speakers, so a bridge runs at home |
| 43 | Multiroom | Only groups that already exist in the speaker's own app |
| 44 | Active device stays paused | Released after 10 minutes |
| 45 | Moving paused music | Stays paused on the new device |
| 46 | Volume | Belongs to the device, does not move with the music |
| 47 | Two devices played independently while one was offline | The most recent user action wins, the other one pauses |
| 48 | Speakers of a bridge | The owner can switch off that other users may add them; default is on |
| 49 | Main source (2026-12-22) | Only YouTube Music for everything the app searches; regular YouTube only for links pasted by hand |
| 50 | Artist download | All albums, EPs and singles preselected, single ones can be deselected; songs of singles that are on a selected album or EP are skipped |
| 51 | Album and artist download | No playlist is created; the tracks appear under artists and albums, in album order |
| 52 | Place of the YouTube Music search | Replaced by 61: one search for both |
| 53 | Queue order | Single songs before playlists, albums and artists |
| 54 | Android app (2026-12-22) | Kotlin with the web app in a WebView; Media3 plays, counts and downloads natively (§5.6). Replaces the plan of a completely native UI on the same day |
| 55 | Desktop app | A shell around the web app, loaded from the server |
| 56 | Live on all devices | Also playlists, likes, history and home, account settings |
| 57 | Own devices that are not reachable | Greyed out with "last online", forgotten after 30 days |
| 58 | When an Android phone can be chosen | While the app is open or plays, and up to 10 minutes after a pause; no push, no permanent service |
| 59 | Transfer to a device that does not answer | The music stays where it is, message after 5 s |
| 60 | Look (2026-12-22) | Redesign for all apps (docs/design.md): color from the cover, can be replaced by six fixed colors; brightness follows the system |
| 61 | Search | One field for the library, YouTube Music and links |
| 62 | "Import" in the navigation | Gone; downloads are a button with progress and a dot for open questions |
| 63 | Logo | "Play-b", ink on honey yellow |
| 64 | YouTube Music rate limit (2026-12-22) | One limit for all catalog requests of the server; after a block nothing is requested for 5 minutes or more instead of retrying (§3.9) |
| 65 | Own music (2026-12-22) | Upload in the app by every user, no folder on the server |
| 66 | Quality of own files | AAC unchanged, everything else AAC 256 kbit/s; the original is not kept |
| 67 | Own file of a song that the library has | The user is asked: overwrite the audio or skip |
| 68 | Desktop app (2026-12-22) | Electron, for Linux as AppImage and pacman package; player unchanged, new are tray, running on with the window closed, one instance, autostart |
| 69 | Archive of the downloads (2026-12-22) | Finished imports move there after 24 h; ones with missing songs stay until the user or the library settles them |
| 70 | Deleting a half failed import | Goes together with its songs that never loaded; playlist and loaded songs stay |
| 71 | Stopping downloads | Possible for every import; loaded songs stay |
| 72 | Crossfade (2026-12-22) | Like Spotify: off by default, up to 12 s, only when tracks change by themselves; belongs to the account |

---

## Appendix A: Database schema

SQLAlchemy 2 declarative models in `models.py`, created by Alembic migrations. Timestamps are `DateTime` holding naive
UTC values (`models.utcnow()`). "FK → x (cascade)" means `ON DELETE CASCADE`; "(set null)" means `ON DELETE SET NULL`.

**users**: `id` int PK · `username` text not null, unique, `COLLATE NOCASE` · `password_hash` text not null · `role` text
not null (`admin`|`user`) · `locale` text null (`en`|`de`; null = browser) · `theme` text not null default `dark` (unused since migration 0011, which says why) · `brightness` text not null default `system` (`system`|`dark`|`light`) · `color` text not null default `cover` (`cover`|`ocean`|`honey`|`coral`|`fir`|`lilac`|`graphite`)
(`dark`|`light`) · `normalize_volume` bool not null default true · `crossfade_s` int not null default 0 (0–12, 0 = off; migration 0014) · `created_at` datetime not null

**invites**: `token` text PK · `created_by` int FK → users (cascade) not null · `created_at` · `expires_at` (created + 7
days) · `used_by` int FK → users (set null) null · `used_at` datetime null

**sessions**: `id` text PK (HMAC hex) · `user_id` int FK → users (cascade) not null · `created_at` · `last_seen_at` ·
`expires_at` · `user_agent` text null (max 300 chars)

**api_tokens** (migration 0003): `id` int PK · `user_id` int FK → users (cascade) not null · `name` text not null (1–50
chars) · `token_hash` text not null unique (HMAC hex) · `created_at` datetime not null · `last_used_at` datetime null ·
index on `user_id`

**artists**: `id` int PK · `name` text not null · `name_normalized` text not null unique

**albums**: `id` int PK · `title` text not null · `title_normalized` text not null · `artist_id` int FK → artists
(cascade) not null · `year` int null · unique (`artist_id`, `title_normalized`)

**tracks**: `id` int PK · `youtube_id` text not null unique · `title` text not null · `artist_id` int FK → artists not
null · `album_id` int FK → albums (set null) null · `track_number` int null (migration 0009; position on the album, cleared when
the album changes) · `year` int null · `duration_s` int null · `status` text not null
(`pending`|`downloading`|`processing`|`ready`|`failed`) · `error_code` text null · `error` text null · `file_path` text
null · `file_size` int null · `codec` text null · `bitrate` int null (kbit/s) · `loudness_lufs` float null · `gain_db`
float null · `has_cover` bool not null default false · `cover_hue` int null (0-359) · `cover_saturation` float null (0-1) · `needs_metadata` bool not null default false · `uploaded` bool not null default false (migration 0012, §3.10) · `source_title` text not null · `source_channel` text not null ·
`added_by` int FK → users (set null) null · `added_at` datetime not null · index on `added_at`, `artist_id`, `album_id`

**playlists**: `id` int PK · `owner_id` int FK → users (cascade) not null · `name` text not null (1–100 chars) ·
`description` text not null default `''` (max 1000) · `visibility` text not null default `private`
(`private`|`shared`|`collaborative`) · `cover_path` text null · `source_youtube_playlist_id` text null ·
`source_spotify_playlist_id` text null (migration 0002) · `created_at` ·
`updated_at` (bumped on every change incl. track changes)

**playlist_tracks**: PK (`playlist_id`, `track_id`) · `playlist_id` FK → playlists (cascade) · `track_id` FK → tracks
(cascade) · `position` int not null (0-based, contiguous) · `added_by` int FK → users (set null) null · `added_at` ·
index (`playlist_id`, `position`)

**playlist_follows**: PK (`user_id`, `playlist_id`) · both FK (cascade) · `created_at`

**likes**: PK (`user_id`, `track_id`) · both FK (cascade) · `created_at`

**play_history**: `id` int PK · `user_id` FK (cascade) · `track_id` FK (cascade) · `played_at` · `played_ms` int not null ·
index (`user_id`, `played_at`)

**player_state**: `user_id` int PK, FK (cascade) · `state` JSON not null · `updated_at` datetime not null · `revision` int not null default 0
(migration 0006). `state` holds the session (§5.2): `queue`, `original_queue`, `index`, `position_ms`, `context`, `shuffle`,
`repeat`, `queue_revision`, `position_revision` and, while an output plays, `output: {id, play_id, counted, heard_ms}`.

**bridges** (migration 0007): `id` int PK · `owner_id` int FK → users (cascade) not null · `name` text not null (1–50) ·
`token_hash` text not null unique · `shared` bool not null default true · `created_at` datetime not null · `last_seen_at`
datetime null · index on `owner_id`

**outputs** (migration 0007): `id` int PK · `bridge_id` int FK → bridges (cascade) not null · `external_id` text not null ·
`kind` text not null (`local`|`cast`|`sonos`|`dlna`|`snapcast`) · `name` text not null · `model` text null · `is_group` bool not null
default false · `last_seen_at` datetime not null · unique (`bridge_id`, `external_id`)

**user_outputs** (migration 0007): PK (`user_id` FK → users, `output_id` FK → outputs, both cascade) · `created_at` datetime
not null

**devices** (migration 0010): PK (`user_id` int FK → users (cascade), `device_id` text) · `name` text not null (1–50) · `type` text
not null (`desktop`|`phone`|`tablet`) · `created_at` datetime not null · `last_seen_at` datetime not null

**uploads** (migration 0012): `id` int PK · `user_id` int FK → users (cascade) not null · `source_id` text not null (id of the
file, later `tracks.youtube_id`) · `file_name` text not null · `file_size` int not null · `title` text not null · `artist` text not
null · `album` text null · `album_artist` text null (only when it is not `artist`) · `track_number` int null (later discs count
from 1001, 2001, …) · `year` int null · `duration_s` int not null · `created_at` datetime not null · unique (`user_id`, `source_id`)

**import_jobs**: `id` int PK · `user_id` FK → users (cascade) not null · `url` text not null (`upload:` for own files) · `type` text not null
(`video`|`playlist`) · `title` text not null · `status` text not null (`queued`|`running`|`done`|`failed`) · `total` int ·
`done` int · `failed` int · `skipped` int (all default 0) · `playlist_id` int FK → playlists (set null) null · `created_at`
· `finished_at` datetime null · `archived_at` datetime null (migration 0013; null while the import is active)

**import_job_items**: `id` int PK · `job_id` FK → import_jobs (cascade) not null · `position` int not null ·
`youtube_id` text not null · `title` text not null · `track_id` int FK → tracks (set null) null · `status` text not null
(`queued`|`downloading`|`processing`|`done`|`reused`|`failed`|`skipped`) · `progress` float not null default 0 (0..1) ·
`attempts` int not null default 0 · `next_attempt_at` datetime null · `error_code` text null · `error` text null · index
(`status`, `next_attempt_at`)

Job status rules: `queued` while no item has started; `running` while any item is `queued`/`downloading`/`processing`
and at least one has started or finished; when no item is active any more: `failed` if every non-skipped item failed
(or there are no non-skipped items), otherwise `done`; `finished_at` is set then. Counters: `total` = number of items,
`done` = items `done` or `reused`, `failed` = items `failed`, `skipped` = items `skipped`.

**spotify_imports** (migration 0002): `id` int PK · `user_id` int FK → users (cascade) not null · `source` text not
null (`link`|`csv`) · `url` text not null (canonical `https://open.spotify.com/playlist/{id}` or the CSV file name) ·
`name` text not null (1–100 chars) · `spotify_playlist_id` text null · `cover_url` text null · `status` text not null
(`searching`|`review`|`imported`) · `total` int · `searched` int (both default 0) · `truncated` bool not null default
false · `job_id` int FK → import_jobs (set null) null · `playlist_id` int FK → playlists (set null) null · `created_at`
datetime not null · index on `user_id`

**spotify_import_tracks** (migration 0002): `id` int PK · `import_id` int FK → spotify_imports (cascade) not null ·
`position` int not null (0-based, Spotify order) · `spotify_track_id` text null · `title` text not null · `artists` JSON
not null (list of names, at least one) · `album` text null · `year` int null · `duration_ms` int null · `search_status`
text not null default `pending` (`pending`|`done`|`failed`) · `error_code` text null · `query` text null (last query
used) · `candidates` JSON not null default `[]` (list of candidate objects, see appendix B `SpotifyCandidate` without
`existing_track_id`, sorted by score desc) · `selected_youtube_id` text null · index (`import_id`, `position`) · index on
`search_status`

Spotify import status rules (`spotify_import.refresh_spotify_import`): `searched` = tracks whose `search_status` is not
`pending`; `total` = number of tracks; a `searching` import becomes `review` when no track is `pending`; `imported` is
set only by confirm and never changes again.

**spotify_track_matches** (migration 0002): `spotify_track_id` text PK · `youtube_id` text not null · `updated_at`
datetime not null

**server_state**: `key` text PK · `value` text not null. Keys: `ytdlp_last_check_at`, `ytdlp_last_update_at`,
`last_download_success_at`, `last_backup_at`, `cookies_uploaded_at` (ISO strings).

**tracks_fts**: FTS5 virtual table `tracks_fts(title, artist, album, tokenize="unicode61 remove_diacritics 2",
prefix="2 3")`, `rowid` = `tracks.id`. Written only through `catalog.reindex_tracks(session, track_ids)` and
`catalog.remove_from_index(session, track_ids)`, which every code path that creates, edits, merges or deletes tracks,
artists or albums calls.

---

## Appendix B: HTTP API

Conventions: JSON bodies, snake_case, `/api` prefix, timestamps ISO 8601 UTC with `Z`. Errors:
`{"error": {"code": "...", "message": "..."}}` (codes in appendix C; validation errors add `"fields": [...]`).
`201` for creates that return a body, `204` for success without body. "auth" = logged in, "admin" = role admin.

### Shared objects

```
UserRef      {id, username}
User         {id, username, role, created_at}
Me           User + {locale: "en"|"de"|null, theme: "system"|"dark"|"light", color, normalize_volume: bool, crossfade_s: 0..12}   # theme is the column brightness
ArtistRef    {id, name}
AlbumRef     {id, title}
Track        {id, youtube_id, title, artist: ArtistRef, album: AlbumRef|null, year, duration_s, status, error_code,
              error, has_cover, uploaded: bool, cover_color: {hue: 0..359, saturation: 0..1}|null, gain_db, added_by: UserRef|null, added_at, liked: bool, can_delete: bool}
Artist       {id, name, track_count}
Album        {id, title, year, artist: ArtistRef, track_count, cover_youtube_id: str|null}
Playlist     {id, name, description, visibility, owner: UserRef, track_count, duration_s,
              cover_youtube_ids: [str] (first 4 distinct tracks with cover), has_custom_cover, followed: bool,
              is_owner: bool, can_add: bool, can_reorder: bool, created_at, updated_at}
PlaylistEntry {track: Track, position, added_by: UserRef|null, added_at, can_remove: bool}
JobItem      {id, position, youtube_id, title, status, progress, attempts, error_code, error, track_id, unresolved: bool}
Job          {id, url, type, title, status, total, done, failed, skipped, cancelled: int (part of skipped),
              unresolved: int (part of failed), playlist_id, created_at, finished_at, archived_at, user: UserRef}
JobDetail    Job + {items: [JobItem]}
SpotifyImport {id, source: "link"|"csv", url, name, spotify_playlist_id, cover_url, status: "searching"|"review"|"imported",
              total, searched, truncated, job_id, playlist_id, created_at}
SpotifyCandidate {youtube_id, title, channel, duration_s, thumbnail_url, source: "search"|"known"|"link", score,
              breakdown: {title, artist, duration, channel, penalty}, penalty_words: [str], existing_track_id: int|null}
SpotifyImportTrack {id, position, spotify_track_id, title, artists: [str], album, year, duration_ms,
              search_status: "pending"|"done"|"failed", error_code, query, candidates: [SpotifyCandidate],
              selected_youtube_id}
SpotifyImportDetail SpotifyImport + {tracks: [SpotifyImportTrack]}
Upload       {id, file_name, file_size, title, artist, album, year, duration_s, created_at,
              existing_track: {id, title, artist: str, album: str|null, duration_s, uploaded}|null (same song, §3.10)}
PlayerContext {type: "playlist"|"album"|"artist"|"liked"|"tracks"|"search"|null, id: int|null}
PlayerSession {epoch: str, seq, revision, queue_revision, index, track_id: int|null, context: PlayerContext, shuffle: bool,
              repeat: "off"|"all"|"one", is_playing, position_ms, position_revision, duration_ms: int|null,
              active: Target|null, pending: Target|null (was asked to take over, has not answered yet),
              notice: "target_lost"|"taken_over"|"play_blocked"|"tracks_failed"|"transfer_failed"|null,
              notice_name: str|null}
PlayerQueue  {queue_revision, queue: [track_id], original_queue: [track_id]|null (order before shuffle)}
Target       {kind: "client"|"output", id: str, device_id: str|null, name,
              type: "desktop"|"phone"|"tablet"|"player"|"cast"|"sonos"|"dlna"|"snapcast",
              volume: float|null (cannot be set)}
Device       Target + {online: bool, active: bool, is_group: bool, last_seen_at: str|null (only offline clients)}
Bridge       {id, name, shared, online, last_seen_at: str|null, created_at}
Output       {id, bridge: {id, name}, kind: "local"|"cast"|"sonos"|"dlna"|"snapcast", name, model: str|null, is_group, online,
              added: bool}
```

`PlayerSession.position_ms` is the position at the moment the answer is built. For `kind: "client"`, `id` is the
`client_id`, for outputs the output id as a string, for a client that is offline its `device_id`.

Cover image URLs are built by the client: `/api/covers/{youtube_id}?size=120|600`, playlist custom cover:
`/api/playlists/{id}/cover`.

### Auth (`api/auth.py`)

| Method & path | Access | Body / query | Response |
|---|---|---|---|
| GET `/api/auth/status` | public | | `{setup_required: bool}` |
| POST `/api/auth/setup` | public | `{username, password}` | 201 `Me` + cookie; 409 `setup_done` if any user exists |
| POST `/api/auth/login` | public | `{username, password}` | `Me` + cookie; 401 `invalid_credentials`; 429 `rate_limited` |
| POST `/api/auth/app-login` | public, no Origin needed | `{username, password, device_name}` | `{token, user: Me}` (§5.4); errors as for login |
| POST `/api/auth/logout` | auth | | 204, session deleted, cookie cleared; the device named by `X-Client-Id` is forgotten |
| GET `/api/auth/me` | auth | | `Me`; 401 `not_authenticated` |
| GET `/api/auth/invite/{token}` | public | | `{expires_at}`; 404 `invite_invalid` (unknown, used, expired) |
| POST `/api/auth/register?token=` | public | `{username, password}` | 201 `Me` + cookie; 404 `invite_invalid`; 409 `username_taken` |

Validation failures of username/password: 422 `invalid_username` / `password_too_short`.

### Me (`api/me.py`)

| Method & path | Access | Body | Response |
|---|---|---|---|
| PATCH `/api/me` | auth | `{locale?, theme?, color?, normalize_volume?, crossfade_s?}` | `Me` |
| POST `/api/me/password` | auth | `{current_password, new_password}` | 204; 403 `wrong_password`; other sessions deleted |
| GET `/api/me/sessions` | auth | | `[{id, user_agent, created_at, last_seen_at, current: bool}]` newest first |
| DELETE `/api/me/sessions/{id}` | auth | | 204; 404 `session_not_found` (also for other users' sessions) |

### API tokens and shortcut (`api/tokens.py`, `api/shortcut.py`)

| Method & path | Access | Body | Response |
|---|---|---|---|
| GET `/api/me/tokens` | auth | | `[ApiToken]` own, newest first; `ApiToken` = `{id, name, created_at, last_used_at: str\|null}` |
| POST `/api/me/tokens` | auth | `{name}` | 201 `ApiToken + {token}` (the only time the token is readable) |
| DELETE `/api/me/tokens/{id}` | auth | | 204; 404 `token_not_found` (also for other users' tokens) |
| POST `/api/shortcut/import` | API token (no cookie, no Origin needed) | `{url}` (a link, or text that contains one) | 201 `{title, kind: "video"\|"playlist", already_in_library: bool}`; 401 `not_authenticated`; else like POST `/api/import` |

### Invites and users (`api/invites.py`, `api/users.py`)

| Method & path | Access | Body | Response |
|---|---|---|---|
| POST `/api/invites` | admin | | 201 `{token, url, created_at, expires_at}`; `url` = `PUBLIC_URL/register?token=…` |
| GET `/api/invites` | admin | | open invites (unused, unexpired) `[{token, url, created_by: UserRef, created_at, expires_at}]` |
| DELETE `/api/invites/{token}` | admin | | 204; 404 `invite_invalid` |
| GET `/api/users` | admin | | `[User + {track_count}]` by username |
| PATCH `/api/users/{id}` | admin | `{role}` | `User`; 409 `last_admin` |
| DELETE `/api/users/{id}` | admin | | 204; 409 `cannot_delete_self` / `last_admin`; 404 `user_not_found` |

### Import (`api/imports.py`)

| Method & path | Access | Body / query | Response |
|---|---|---|---|
| POST `/api/import/preview` | auth | `{url, mode?: "video"\|"playlist"}` | see below; 400 `invalid_url`/`unsupported_url`; 422 with a downloader code (appendix C) |
| POST `/api/import` | auth | `{url, mode: "video"\|"playlist", playlist_id?: int, title?: str, artist?: str}` | 201 `JobDetail`; 403 `forbidden` if the user may not add to `playlist_id`; 404 `playlist_not_found` |
| GET `/api/import/jobs` | auth | `?scope=mine\|all` (all: admin only, else 403) | `[Job]` newest first; `mine` without the archive, `all` with it, max 100 |
| GET `/api/import/jobs/{id}` | owner or admin | | `JobDetail`; 404 `job_not_found` |
| POST `/api/import/jobs/{id}/retry` | owner or admin | | `JobDetail`; 409 `nothing_to_retry` if no item failed |
| POST `/api/import/jobs/{id}/cancel` | owner or admin | | `JobDetail`; 409 `nothing_to_cancel` (§3.11) |
| POST `/api/import/jobs/{id}/archive` | owner or admin | | 204; 409 `job_active` |
| DELETE `/api/import/jobs/{id}` | owner or admin | | 204; 409 `job_active` (§3.11) |
| GET `/api/import/archive` | auth | `?limit=1..10000` (default 100) | `[Job]` own archived, newest first |
| POST `/api/import/archive` | auth | | 204: archives own imports that ended with nothing unresolved |
| DELETE `/api/import/archive` | auth | | 204: deletes all own archived imports |

Preview responses:
```
{kind: "needs_choice", video_id, playlist_id}                       URL has v= and list= (not RD) and no mode given
{kind: "video", video: {youtube_id, title, artist, album, year, duration_s, thumbnail_url, source_title,
                        source_channel, existing_track_id: int|null}}
{kind: "playlist", playlist: {youtube_playlist_id, title, channel, count, truncated: bool,
                              entries: [{youtube_id, title, duration_s, available: bool, existing_track_id}]}}
```
`mode` is required in `POST /api/import` and must fit the URL (`mode: "playlist"` needs a list ID, else 400
`unsupported_url`). `title`/`artist` overrides apply only to `mode: "video"` and only to a newly created track.
`playlist_id` applies only to `mode: "video"`. `mode: "playlist"` always creates a new private playlist owned by the user,
named like the YouTube playlist, with `source_youtube_playlist_id` set, containing the entries in YouTube order (reused and
new tracks; new tracks appear there greyed out until ready; skipped entries are not added; tracks that fail later stay in
the playlist greyed out).

### Own files (`api/uploads.py`)

All endpoints: auth, and only the owner sees or changes an upload (others get 404 `upload_not_found`).

| Method & path | Body / query | Response |
|---|---|---|
| POST `/api/uploads?file_name=` | the file itself as the body, no form | 201 `Upload` (the waiting one when the same file is sent again); 400 `invalid_audio`; 409 `already_in_library` with `other_id`; 413 `too_large` (> 1 GiB); 507 `storage_full` |
| GET `/api/uploads` | | `[Upload]` by album artist, album and track number |
| PATCH `/api/uploads/{id}` | `{title?, artist?, album?: str\|null, year?: int\|null}` | `Upload`, compared with the library again; rules as for tracks |
| DELETE `/api/uploads/{id}` / `/api/uploads` | | 204; one / all own |
| POST `/api/uploads/import` | `{replace: [id], skip: [id]}` | `{job: JobDetail\|null, waiting: int}`: imports everything that needs no decision and `replace`, deletes `skip`; `waiting` files are left |

### Spotify imports (`api/spotify_imports.py`)

All endpoints: auth, and only the owner sees or changes an import (others get 404 `spotify_import_not_found`, admins
too). `{track_id}` is the id of a `spotify_import_tracks` row of that import (else 404 `spotify_import_not_found`).

| Method & path | Body | Response |
|---|---|---|
| POST `/api/spotify-imports` | `{url}` | 201 `SpotifyImportDetail` (status `searching`); 400 `invalid_url`/`unsupported_url`; 404 `spotify_playlist_not_found`; 502 `spotify_unavailable`; 422 `empty_playlist` |
| POST `/api/spotify-imports/csv` | multipart `file` (≤ 2 MB), optional form field `name` | 201 `SpotifyImportDetail`; 400 `invalid_csv`; 413 `too_large`; 422 `empty_playlist` |
| GET `/api/spotify-imports` | | `[SpotifyImport]` own, newest first, max 50 |
| GET `/api/spotify-imports/{id}` | | `SpotifyImportDetail` (tracks by position) |
| DELETE `/api/spotify-imports/{id}` | | 204 (playlist and job made by confirm stay) |
| PATCH `/api/spotify-imports/{id}/tracks/{track_id}` | `{selected_youtube_id: str\|null}` | `SpotifyImportTrack`; 400 `not_a_candidate`; 409 `spotify_import_done` |
| POST `/api/spotify-imports/{id}/tracks/{track_id}/search` | `{query?: str}` | `SpotifyImportTrack` (a search error is stored on the track: `search_status: "failed"`, `error_code`); 409 `spotify_import_done` |
| POST `/api/spotify-imports/{id}/tracks/{track_id}/link` | `{url}` | `SpotifyImportTrack` with the video as selected candidate (source `link`); 400 `invalid_url`/`unsupported_url` (not a single video); 422 download code; 409 `spotify_import_done` |
| POST `/api/spotify-imports/{id}/confirm` | | 201 `JobDetail`; 409 `spotify_import_not_ready` (still searching) / `spotify_import_done`; 400 `nothing_selected` |

`existing_track_id` of a candidate is computed when the response is built (the library track with that `youtube_id`, any
status). Tracks are returned with candidates sorted by score desc.

### YouTube Music (`api/ytmusic.py`)

All endpoints: auth. Unknown album or artist: 404 `ytmusic_not_found`; YouTube Music not readable: 502 `ytmusic_unavailable`,
paused after a block: 503 `ytmusic_rate_limited`.

| Method & path | Body / query | Response |
|---|---|---|
| GET `/api/ytmusic/search` | `q` (max 200 characters) | `{songs: [YtMusicTrack], albums: [YtMusicRelease], artists: [{channel_id, name, thumbnail_url}]}`; empty lists for an empty `q` |
| GET `/api/ytmusic/albums/{browse_id}` | | `YtMusicRelease + {tracks: [YtMusicTrack]}` |
| POST `/api/ytmusic/albums/{browse_id}/import` | | 201 `JobDetail`; 422 `empty_playlist` if no track is available |
| GET `/api/ytmusic/artists/{channel_id}` | | `{channel_id, name, releases: [YtMusicRelease], truncated, max_import_releases: 200}` |
| POST `/api/ytmusic/artists/{channel_id}/import` | `{album_ids: [browse_id]}` (1–200) | 201 `JobDetail`; ids that are not releases of the artist are ignored, 404 `ytmusic_not_found` if none is left; 422 `empty_playlist` |

```
YtMusicTrack   {youtube_id: str|null (null = not available), title, artists: [str], artist_ids: [str|null], album,
                duration_s, thumbnail_url, existing_track_id: int|null}
YtMusicRelease {browse_id, title, artists: [str], artist_ids: [str|null], kind: "album"|"ep"|"single", year, thumbnail_url}
artist_ids: channel ids in the order of artists, null for an artist without a page on YouTube Music
```

### Events (`api/events.py`)

`GET /api/events` (auth), `text/event-stream`. With the query parameters `client_id` (1–64), `device_id`, `name` (1–50),
`type=desktop|phone|tablet` and `volume` (missing = cannot be set) the connection registers the app as a playback device
(§5.2). Events (`event:` field, JSON `data:`). Events of a topic (§5.4) have the `id:` `{topic}:{version}`:

| event | data | Topic | Recipients |
|---|---|---|---|
| `sync` | `{epoch, stream_id, player: PlayerSession, devices: [Device], versions: {topic: int}}`, first event of every stream | | the new stream |
| `ping` | `{}` every 20 s | | everyone |
| `changed` | `{topic, by: client_id\|null, …}`; `playlists`: `playlist_id`; `likes`: `track_id`, `liked` | as named | `likes`, `history`, `me`, `devices`, `spotify_imports`, `uploads`: the user (`devices` of outputs and bridges: everyone); `jobs`: the job owner and admins; `playlists`: everyone who may or could see it; `library`: everyone |
| `track` | `{id, youtube_id, status}` (status `deleted` on deletion) | `library` | everyone |
| `job` | `Job` | `jobs` | job owner and admins |
| `job_item` | `{job_id, item: JobItem}` | `jobs` | job owner and admins |
| `spotify_import` | `SpotifyImport` | `spotify_imports` | import owner and admins |
| `spotify_import_track` | `{import_id, track: SpotifyImportTrack}` | `spotify_imports` | import owner and admins |
| `player` | `PlayerSession` on every new `seq` | | only the user's own clients, except the one that caused it |
| `player_volume` | `{volume, seq}`: the volume of the active target changed | | only the user's own clients |
| `transfer_request` | `{transfer_id}`: take over the music (accept within 5 s) | | only the chosen client |

`by` is the header `X-Client-Id` of the request that changed something; web and native apps send it with every request.
Progress updates of an item are sent at most once per second per item.

| Method & path | Body | Response |
|---|---|---|
| POST `/api/events/alive` | `{stream_id}` | `{epoch, seq, versions}`; 410 `stream_gone` |

### Tracks and covers (`api/tracks.py`, `api/covers.py`)

| Method & path | Access | Body / query | Response |
|---|---|---|---|
| GET `/api/tracks` | auth | `query`, `sort=added_at\|title\|artist\|album\|duration` (default `added_at`), `order=asc\|desc` (default `desc` for added_at, else `asc`), `artist_id`, `album_id`, `added_by=me`, `status=all\|ready` (default all), `limit` (1–200, default 50), `cursor`, `ids` (comma-separated, max 1000) | `{items: [Track], next_cursor: str\|null}`; `query` uses FTS (prefix match per word), without a hit typos are allowed (§6.6); with `ids` all other parameters are ignored and the existing tracks are returned in the given order without paging |
| GET `/api/tracks/{id}` | auth | | `Track`; 404 `track_not_found` |
| PATCH `/api/tracks/{id}` | auth | `{title?, artist?, album?: str\|null, year?: int\|null}` | `Track`; empty title/artist → 422 |
| DELETE `/api/tracks/{id}` | importer or admin | | 204; 403 `forbidden`; 409 `track_busy` while `downloading`/`processing` |
| POST `/api/tracks/{id}/source` | auth | `{url}` (YouTube video link) | `Track` (status `pending`, new `youtube_id`) and a new `video` job; 400 `invalid_url`/`unsupported_url`/`same_source`; 409 `track_busy`; 409 `source_in_use` with `other_id`; 422 download code (§3.7) |
| GET `/api/tracks/{id}/stream` | auth | `Range` header | `audio/mp4`, 200/206; 409 `track_not_ready` |
| GET `/api/covers/{youtube_id}` | auth | `size=120\|600` (default 600) | `image/jpeg`, `Cache-Control: private, max-age=86400`; 404 `cover_not_found` |

Cursor: opaque string (base64 of the offset). Track `artist`/`album` edits use get-or-create by normalized name (album under
the track's artist after the edit); `album: null` removes the album.

### Artists, albums, search (`api/artists.py`, `api/albums.py`, `api/search.py`)

| Method & path | Access | Body / query | Response |
|---|---|---|---|
| GET `/api/artists` | auth | `sort=name\|track_count` | `[Artist]` |
| GET `/api/artists/{id}` | auth | | `Artist + {albums: [Album], appears_on: [Album], tracks: [Track], duration_s}`; `appears_on`: albums of other artists with a track of this one; 404 `artist_not_found` |
| PATCH `/api/artists/{id}` | auth | `{name}` | `Artist`; 409 `artist_exists` + `"other_id"` in the error object |
| POST `/api/artists/{id}/merge` | auth | `{into_id}` | `Artist` (target); 400 `merge_into_self` |
| GET `/api/albums` | auth | `sort=title\|year\|artist` | `[Album]` |
| GET `/api/albums/{id}` | auth | | `Album + {tracks: [Track], duration_s}`; 404 `album_not_found` |
| GET `/api/search` | auth | `q`, `limit` (default 20, per group) | `{youtube: {kind: "video"\|"playlist"\|"needs_choice", video_id, playlist_id}\|null, tracks, artists, albums, playlists}`; if `q` is a YouTube URL only `youtube` is filled |

Artist/album lists contain only entries with at least one track. Track lists inside an artist are ordered by
`added_at` ascending, inside an album by `track_number` (tracks without one last), then `added_at`. `duration_s` sums `ready` tracks.

### Playlists (`api/playlists.py`)

| Method & path | Access | Body | Response |
|---|---|---|---|
| GET `/api/playlists` | auth | `?scope=library\|discover` | library: own + followed, by `updated_at` desc; discover: others' shared/collaborative not followed |
| POST `/api/playlists` | auth | `{name, description?, visibility?}` | 201 `Playlist` |
| GET `/api/playlists/{id}` | can see | | `Playlist + {entries: [PlaylistEntry]}`; others' private → 404 `playlist_not_found` |
| PATCH `/api/playlists/{id}` | owner | `{name?, description?, visibility?}` | `Playlist`; to private deletes follows |
| DELETE `/api/playlists/{id}` | owner | | 204 |
| POST `/api/playlists/{id}/tracks` | can add | `{track_ids: [int], position?: int}` | `{added: int, skipped: int}` (skipped = already in playlist) |
| DELETE `/api/playlists/{id}/tracks` | can remove | `{track_ids: [int]}` | 204; 403 if any track may not be removed (nothing is removed then) |
| PATCH `/api/playlists/{id}/tracks/order` | can reorder | `{track_ids: [int]}` (complete new order) | 204; 400 `order_mismatch` if not a permutation |
| PUT / DELETE `/api/playlists/{id}/follow` | auth | | 204; 400 `cannot_follow` (own or private playlist) |
| GET `/api/playlists/{id}/cover` | can see | | `image/jpeg`; 404 `cover_not_found` |
| PUT `/api/playlists/{id}/cover` | owner | multipart `file` (jpeg/png/webp, ≤ 5 MB) | `Playlist`; 400 `invalid_image`; 413 `too_large` |
| DELETE `/api/playlists/{id}/cover` | owner | | 204 |

Permissions (`playlists.py`): *see* = owner, or visibility shared/collaborative. *add* = owner, or collaborative.
*reorder* = owner, or collaborative. *remove entry* = owner, or collaborative and `entry.added_by` = user. Owner-only:
PATCH, DELETE, cover. Track `ready` status is not required to add (pending tracks show greyed out).

### Likes, history (`api/likes.py`, `api/history.py`)

| Method & path | Access | Body | Response |
|---|---|---|---|
| PUT / DELETE `/api/likes/{track_id}` | auth | | 204 (idempotent); 404 `track_not_found` |
| GET `/api/likes` | auth | | `[Track]` by like time desc |
| POST `/api/history` | auth | `{track_id, played_ms}` | 204; 400 `play_too_short` if `played_ms < min(30000, duration_s × 500)` |
| GET `/api/history` | auth | `?limit=50` (max 200) | `[{track: Track, played_at}]` newest first |

### Player (`api/player.py`)

All auth; body at most 256 KB (413 `too_large`).

| Method & path | Body | Response |
|---|---|---|
| GET `/api/player` | | `PlayerSession` |
| GET `/api/player/queue` | | `PlayerQueue` |
| PATCH `/api/player` | `{client_id, base_revision, automatic: bool = false, changes: {queue?, original_queue?, index?, context?, shuffle?, repeat?, is_playing?, position_ms?}}` | `PlayerSession`; 409 `player_conflict`; 409 `not_active` (`automatic` from another client) |
| POST `/api/player/transfer` | `{kind, id, client_id?}` (`client_id` = the caller) | `PlayerSession`, with `pending` when another client was asked; 404 `device_not_found`; 409 `device_offline` |
| POST `/api/player/transfer/{transfer_id}/accept` | | `PlayerSession`; 404 `transfer_not_found` (too late or replaced) |
| POST `/api/player/command` | `{client_id, command_id, command: {type, …}}`, see below | `PlayerSession`; 409 `not_active` (`ended`), `player_conflict` (`remove`, `move`, `jump`) |
| POST `/api/player/progress` | `{client_id, position_revision, position_ms, duration_ms: int\|null, is_playing, volume: float\|null}` | `PlayerSession`; 409 `not_active` |
| POST `/api/player/claim` | `{client_id, action_age_ms, is_playing, position_ms, state: {queue, original_queue, index, context, shuffle, repeat}}` | `PlayerSession`; the caller compares `active.id` with its own id |
| POST `/api/player/blocked` | `{client_id}` | `PlayerSession` (paused, notice `play_blocked`); 409 `not_active` |
| PUT `/api/player/volume` | `{volume: 0..1}` | 204; 409 `no_active_device`; 409 `volume_not_supported` |
| POST `/api/player/leave` | `{client_id}` | 204, also for unknown ids |

Rules for PATCH: `queue` (at most 1000 ids) only together with `index`, which must lie in the resulting queue, or be −1 for
an empty one (422). When the current entry changes without `position_ms`, the position becomes 0. `is_playing: true`
without an active target makes the caller active. The answer has `revision = base_revision + 1`; it is higher when the
server dropped deleted tracks from the queue, and then the client loads the queue again.

Commands (`command.type`; the rest of the object):

| type | fields |
|---|---|
| `play_context` | `track_ids` (at most 1000), `index`, `context?` |
| `play_next`, `add_to_queue` | `track_ids` |
| `remove`, `jump` / `move` | `queue_revision`, `index` / `queue_revision`, `from`, `to` |
| `clear` | – (drops everything after the current track) |
| `shuffle` / `repeat` | `on` / `mode` |
| `play`, `pause`, `next`, `previous` | |
| `seek` | `position_ms` |
| `ended` | `position_revision`; only from the active client, without effect when the position was moved meanwhile |

`command_id` is chosen by the app; a repeated one (the last 50 per user are known) changes nothing.

### Devices and bridges (`api/devices.py`)

All auth. Outputs are visible to the owner of the bridge and, while `shared`, to everyone.

| Method & path | Body | Response |
|---|---|---|
| GET `/api/devices` | | `[Device]`: online browsers and apps, then offline ones, then all added outputs |
| DELETE `/api/devices/{device_id}` | | 204; 404 `device_not_found`; 409 `device_online` |
| GET `/api/outputs` | | `[Output]` |
| PUT / DELETE `/api/outputs/{id}/added` | | 204 (idempotent); 404 `output_not_found` |
| GET `/api/bridges` | | `[Bridge]`, own ones |
| POST `/api/bridges` | `{name}` | 201 `Bridge` + `{token}` (only here) |
| PATCH `/api/bridges/{id}` | `{name?, shared?}` | `Bridge`; 404 `bridge_not_found`. `shared: false` removes the speakers from other users' accounts |
| DELETE `/api/bridges/{id}` | | 204; 404 `bridge_not_found` |

### Bridge protocol (`api/bridge.py`)

Only with `Authorization: Bearer {bridge token}`, otherwise 401 `invalid_bridge_token`.

| Method & path | Content |
|---|---|
| GET `/api/bridge/events` | SSE: comment `connected` once the server knows the connection, event `command`, `: ping` every 15 s |
| PUT `/api/bridge/outputs` | Complete list `[{external_id, kind, name, model, is_group, volume}]`; 204 |
| POST `/api/bridge/report` | `{external_id, play_id: str\|null, status: "playing"\|"paused"\|"ended"\|"error"\|"taken_over", position_ms, duration_ms, volume}`; 204. `play_id: null`: only the volume counts |
| GET `/api/bridge/tracks/{id}/stream`, `/api/bridge/covers/{youtube_id}` | As for users |

```
command {external_id, action: "load"|"play"|"pause"|"seek"|"volume"|"stop", play_id: str|null,
         track?: {id, youtube_id, title, artist, album, duration_ms, gain_db: float|null}, position_ms?, volume?}
```

Reports: at once on every change, every 5 s while playing.

### Home (`api/home.py`)

GET `/api/home` (auth) → `{recently_played: [Track], recently_added: [Track], playlists: [Playlist], rediscover: [Track]}`
as defined in §6.2.

### Admin (`api/admin.py`)

| Method & path | Access | Body | Response |
|---|---|---|---|
| GET `/api/admin/stats` | admin | | see below |
| POST `/api/admin/ytdlp/update` | admin | | `{old_version, new_version, restart_pending: bool}`; 502 `update_failed` |
| PUT `/api/admin/cookies` | admin | multipart `file` | 204; 400 `invalid_cookies` (first line must be `# Netscape HTTP Cookie File` or `# HTTP Cookie File`); 413 `too_large` (> 1 MB) |
| DELETE `/api/admin/cookies` | admin | | 204 |

```
stats = {tracks: {total, ready, failed, pending}, users: int,
         storage: {audio_bytes, covers_bytes, db_bytes, backups_bytes, disk_free_bytes, disk_total_bytes},
         ytdlp: {version, last_check_at, last_update_at, restart_pending: bool},
         last_download_success_at, last_backup_at, cookies: {present: bool, uploaded_at},
         config: {max_parallel_downloads, public_url}, jobs_active: int}
```

---

## Appendix C: Error codes

`code` → HTTP status. The English message in the API is for logs and developers; the UI shows the translation from
`frontend/src/i18n/errors.ts`, which must contain every code below.

| Code | Status | Meaning |
|---|---|---|
| `bad_request`, `validation_error` | 400 / 422 | Generic |
| `not_authenticated` | 401 | No or expired session |
| `invalid_credentials` | 401 | Wrong username or password |
| `forbidden` | 403 | Not allowed |
| `bad_origin` | 403 | Origin check failed |
| `wrong_password` | 403 | Current password wrong |
| `not_found` | 404 | Generic |
| `rate_limited` | 429 | Too many attempts |
| `too_large` | 413 | Upload too large |
| `storage_full` | 507 | No space left on the server |
| `invalid_audio` | 400 | Not a readable audio file |
| `already_in_library` | 409 | Exactly this file is already in the library (`other_id` in the error) |
| `upload_not_found` | 404 | |
| `setup_done` | 409 | Setup already happened |
| `invalid_username` | 422 | Username rules |
| `password_too_short` | 422 | Password rules |
| `username_taken` | 409 | |
| `invite_invalid` | 404 | Unknown, used or expired invite |
| `last_admin` | 409 | Would leave no admin |
| `cannot_delete_self` | 409 | |
| `user_not_found`, `session_not_found`, `track_not_found`, `artist_not_found`, `album_not_found`, `playlist_not_found`, `job_not_found`, `cover_not_found`, `token_not_found` | 404 | |
| `invalid_url` | 400 | Not a URL |
| `unsupported_url` | 400 | URL is not a supported YouTube link |
| `nothing_to_retry` | 409 | Job has no failed items |
| `nothing_to_cancel` | 409 | Job has no queued or downloading items |
| `job_active` | 409 | Job has to end or be stopped before it is archived or deleted |
| `track_not_ready` | 409 | Stream requested for a non-ready track |
| `track_busy` | 409 | Track cannot be deleted while it is downloading or processing |
| `artist_exists` | 409 | Rename collides with another artist |
| `merge_into_self` | 400 | |
| `order_mismatch` | 400 | Reorder list is not a permutation |
| `cannot_follow` | 400 | |
| `invalid_image` | 400 | |
| `invalid_cookies` | 400 | |
| `play_too_short` | 400 | |
| `update_failed` | 502 | yt-dlp update failed |
| `spotify_import_not_found` | 404 | |
| `spotify_playlist_not_found` | 404 | Spotify does not know the playlist or it is private |
| `spotify_unavailable` | 502 | Spotify could not be read (network, or the web player changed: update `SPOTIFY_PLAYLIST_QUERY_HASH`) |
| `ytmusic_not_found` | 404 | YouTube Music does not know the album or artist |
| `ytmusic_unavailable` | 502 | YouTube Music could not be read (network, or its web API changed) |
| `ytmusic_rate_limited` | 503 | YouTube blocked the server's requests, it pauses for some minutes (§3.9) |
| `invalid_csv` | 400 | CSV without a header row with title and artist columns, or not UTF-8 text |
| `empty_playlist` | 422 | The playlist or CSV has no usable tracks |
| `not_a_candidate` | 400 | The video is not a candidate of this track |
| `spotify_import_not_ready` | 409 | The search is still running |
| `spotify_import_done` | 409 | The Spotify import was already imported |
| `nothing_selected` | 400 | No track has a selected video |
| `same_source` | 400 | The track already uses this video |
| `source_in_use` | 409 | Another track already uses this video (`other_id` in the error) |
| `player_conflict` | 409 | The player session changed meanwhile |
| `not_active` | 409 | This client is not the active target |
| `no_active_device` | 409 | Volume without an active target |
| `volume_not_supported` | 409 | The volume of the target cannot be set |
| `device_not_found`, `output_not_found`, `bridge_not_found` | 404 | |
| `device_offline` | 409 | The target is not reachable |
| `device_online` | 409 | A device that is online cannot be removed |
| `transfer_not_found` | 404 | The transfer is over or was replaced |
| `stream_gone` | 410 | The event stream is closed: connect again |
| `invalid_bridge_token` | 401 | |
| **Download/preview codes** (stored in `tracks.error_code` / `import_job_items.error_code`; as API error with 422) | | |
| `video_private` | | Private video |
| `age_restricted` | | Age restriction (cookies.txt may help) |
| `geo_blocked` | | Not available in the server's region |
| `video_unavailable` | | Removed, does not exist, or blocked for copyright |
| `members_only` | | Channel members only |
| `live_stream` | | Live streams and premieres that have not ended are not supported |
| `bot_detected` | | YouTube asks to sign in to confirm you're not a bot (upload cookies.txt) |
| `network_error` | | Network problem (retried) |
| `processing_failed` | | ffmpeg failed |
| `cancelled` | | The user stopped the import (§3.11; never an API error) |
| `unknown_error` | | Anything else (retried) |
