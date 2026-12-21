# Spec: betterspotify, self-hosted music streaming with YouTube as the source

**Version:** v1 · 2026-12-20. All open questions of draft v0.1 are resolved (see §11). Where this spec and a task file
disagree, the task file wins for that task; report the conflict in the task report.

---

## 1. Goal

A self-hosted, Spotify-style music app that runs on a home server. Music enters the system when someone pastes a YouTube
link. The server downloads the audio track, stores it permanently and makes it available to every user of the household
or circle of friends: in the desktop browser and as an installable web app (PWA) on phones.

### Non-goals (for now)

- No searching *on* YouTube from inside the app (links only)
- No native apps, no Subsonic API, no Sonos/Chromecast/DLNA
- No recommendations or algorithms (the "Haven't heard in a while" row in §6.2 is a fixed rule, not an algorithm)
- No video, audio only
- No import of local files
- No subscriptions to channels or playlists, no splitting long mixes by chapters

---

## 2. Users and roles

| Role | May |
|---|---|
| **admin** | Everything a user may, plus: invite and manage users (change role, delete), delete any track, see the server overview (storage, all jobs, config), update yt-dlp, upload cookies.txt |
| **user** | Import links, listen to everything, own playlists, likes, history, edit metadata of **any** track, rename and merge artists |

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
  Playlists, follows, likes, history, player state, sessions, import jobs and unused invites of that user are deleted.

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

---

## 4. Library and data model

Database: **SQLite** (WAL mode, foreign keys on) with **FTS5** for search. The exact schema is in **appendix A**.

- Artists are merged at import by their normalized name (`catalog.normalize_name`: NFKD, strip diacritics, casefold,
  every run of non-alphanumeric characters → one space, trim). Albums are merged by (artist, normalized title).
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
  cookies.txt                  (optional)
  backups/betterspotify-YYYY-MM-DD.db
  tmp/                         (download scratch space, emptied on startup)
```

Paths in the database are relative to `DATA_DIR` (`audio/ab/abc…m4a`). `betterspotify.paths` builds them.

**Storage:** about 1 MB per minute. 1,000 tracks ≈ 4 GB, 10,000 tracks ≈ 40 GB.

---

## 5. Playback

- **Streaming:** `GET /api/tracks/{id}/stream` with HTTP range support (seeking) and
  `Cache-Control: private, max-age=31536000, immutable` (a file never changes for a given track). Auth by session cookie.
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
- **Media Session API:** title, artist and cover (120 and 600 px) on the lock screen and in the notification;
  play/pause/previous/next/seekto handlers so hardware and headphone buttons work.
- **Volume normalization** (user setting, on by default): louder tracks are turned down through `audio.volume`:
  `effective = user_volume × 10^(min(gain_db, 0) / 20)`. Quieter tracks are not boosted (`volume` max 1.0).
  ⚠️ On iOS `audio.volume` is read-only, so normalization has no effect there. Web Audio is deliberately not used because
  it can break background playback on iOS.
- **Remember playback state:** queue, current index, position, context, shuffle and repeat are stored per user locally
  (localStorage) on every change and on the server every 15 s while playing, and on pause/track change. On startup the
  client loads both and uses the newer one (`updated_at`). The server keeps the newer state too (a PUT with an older
  `updated_at` is ignored). Playback never starts automatically; the restored track is paused at the saved position.
- **Keyboard shortcuts (desktop):** Space (play/pause), ←/→ (±10 s), Shift+←/→ (previous/next track), `/` (focus
  search). Ignored while focus is in an input, textarea or contenteditable.

---

## 6. User interface

### 6.1 Layout

Responsive at the 768 px breakpoint (Tailwind `md`):
- **Desktop:** sidebar on the left (Home, Search, Library, Import, then the user's playlists; Settings, Admin for admins at
  the bottom), content in the middle, player bar at the bottom (cover, title/artist, controls, seek bar, volume, queue
  button).
- **Mobile:** tab bar at the bottom (Home, Search, Library, Import), mini player above it; tapping the mini player or
  swiping it up opens the full-screen player (large cover, seek bar, controls, shuffle/repeat, queue); swiping down or the
  close button closes it. A slim top bar shows the app name and a profile button (Settings, Admin for admins, Log out).
- Dark theme by default, light theme optional (user setting). Accent color green.

### 6.2 Areas

| Area | Content |
|---|---|
| **Home** | Recently played (distinct tracks, last 20), recently added (ready tracks of all users, 20), your playlists (library, 10 most recently updated), "Haven't heard in a while" (see below) |
| **Search** | Instant search (debounced 200 ms) over tracks (FTS5: title, artist, album), artists, albums and playlists the user can see. **Detects pasted YouTube links** and offers to import them directly. |
| **Library** | Tabs: Playlists · Liked songs · Artists · Albums · All tracks; sortable and filterable (text filter on the loaded list; All tracks: server-side sort, "Added by me" filter, status filter) |
| **Playlist view** | Cover (2×2 collage of the first 4 distinct covers, or custom image), play, shuffle, follow (for others' shared playlists), reorder tracks by drag & drop, sharing settings, edit name/description/cover |
| **Artist / album** | Tracks, total duration, play; artist: albums, rename, merge |
| **Import** | Large input (also: Ctrl+V anywhere in the app outside text fields opens import with the pasted link), preview, queue with live progress, history of own imports with errors and retry |
| **Track context menu** | Play next, add to queue, add to playlist, like/unlike, edit metadata, go to artist/album, open on YouTube, delete (if allowed) |
| **Settings** | Password, volume normalization on/off, theme, language, active sessions (revoke) |
| **Admin** | Users (role, delete) and invites (create, copy link, revoke), storage usage, jobs of all users, yt-dlp version and update, cookies.txt, server config (read only), last backup |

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

- Web app manifest (name "betterspotify", dark theme color), icons (192, 512, maskable 512, apple-touch-icon) and a
  service worker (vite-plugin-pwa, Workbox `generateSW`), so the app is installable and the app shell starts offline.
  `/api/*` is never cached by the service worker (network only).
- **HTTPS is required:** service worker and installation only work over HTTPS (exception: localhost). See §8.
- **Share target (Android):** "Share → betterspotify" from the YouTube app opens `/share?title=…&text=…&url=…` (GET).
  The page takes the first YouTube URL found in `url`, then `text`, then `title`, and opens the import dialog with it.
  iOS has no share target for PWAs; there it stays copy & paste.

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
| `security.py` | Password hashing, sessions, `current_user` / `require_admin` dependencies |
| `ratelimit.py`, `middleware.py` | Login rate limit, Origin check |
| `youtube_url.py` | Parse/normalize YouTube links |
| `metadata.py` | Metadata heuristic |
| `catalog.py` | Name normalization, artist/album get-or-create, FTS index, cleanup of empty artists/albums |
| `media.py` | ffmpeg/ffprobe wrappers (remux/transcode, probe, loudness, cover) |
| `downloader.py` | `Downloader` protocol, `YtDlpDownloader`, `DownloadError` with error code |
| `importer.py` | Preview, job creation, preview cache |
| `worker.py` | Download worker, retries, restart recovery |
| `events.py` | In-process event bus for SSE |
| `playlists.py` | Playlist permission rules and track ordering |
| `ytdlp_admin.py`, `scheduler.py`, `backup.py`, `home.py` | yt-dlp update/restart, daily background loops, backups, home rows |
| `api/*.py` | One router per area (auth, imports, events, tracks, covers, artists, albums, search, playlists, likes, history, player_state, me, invites, users, admin, home) |

### 7.2 Frontend structure (`frontend/src/`)

| Path | Content |
|---|---|
| `lib/api.ts`, `lib/types.ts` | fetch wrapper; TypeScript types mirroring appendix B (skeleton) |
| `lib/format.ts`, `lib/youtube.ts` | Duration/date formatting; "looks like a YouTube link" detection |
| `i18n/` | `defineMessages`/`useT`, locale store, `errors.ts` (skeleton) |
| `auth/` | `useMe`, auth gate, setup/login/register pages |
| `layout/` | App layout, sidebar, mobile tab bar |
| `player/` | Zustand store, audio engine, player bar, full-screen player, queue panel, media session, shortcuts, persistence |
| `events/` | `useServerEvents` (EventSource → query invalidation) |
| `import/`, `tracks/`, `library/`, `playlists/`, `artists/`, `albums/`, `search/`, `home/`, `settings/`, `admin/` | Feature pages and components |
| `routes.tsx` | Route table |

Routes: `/` home, `/search`, `/library/:tab?` (`playlists`, `liked`, `artists`, `albums`, `tracks`), `/playlists/:id`,
`/artists/:id`, `/albums/:id`, `/import`, `/settings`, `/admin`, `/setup`, `/login`, `/register?token=…`, `/share`.

---

## 8. Operations and security

- **Deployment:** `compose.yaml` with one service, a volume for `/data`, `restart: unless-stopped`, port bound to
  `127.0.0.1:8000`. Configuration by environment variables:

  | Variable | Default | Meaning |
  |---|---|---|
  | `DATA_DIR` | `./data` (image: `/data`) | Database, audio, covers, backups |
  | `MAX_PARALLEL_DOWNLOADS` | `2` | Parallel download items |
  | `DOWNLOAD_PAUSE_S` | `10` | Minimum seconds between two download starts, `0` = no pause |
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
  too.)
- All API, stream and cover endpoints require login, except `GET /api/health`, `GET /api/auth/status`,
  `POST /api/auth/setup`, `POST /api/auth/login`, `GET /api/auth/invite/{token}`, `POST /api/auth/register`.
- **Backup:** daily SQLite snapshot (`VACUUM INTO`) to `/data/backups/betterspotify-YYYY-MM-DD.db`; the 7 newest are kept.
  Audio files can be downloaded again if needed and are not backed up.
- **Background loops** (`scheduler.py`, only when `run_background_tasks` is on): worker; hourly tick that runs the backup
  and the yt-dlp check when the last one is older than 24 h; expired sessions and invites are deleted in the same tick.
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

---

## 10. Later (out of scope)

Offline mode (playlists in Cache Storage) · true gapless and crossfade · iOS shortcut "Send link to betterspotify" ·
lyrics (LRCLIB) · splitting long mixes by chapters · subscribing to YouTube playlists · "Continue on another device" ·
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
| 17 | Player state conflicts | Newest `updated_at` wins, client and server |
| 18 | Album covers | No own file: an album shows the cover of its first ready track with a cover (by `added_at`) |
| 19 | Album track order | By `added_at` ascending (YouTube has no track numbers) |
| 20 | Invites | Always create role `user`; admin can promote |
| 21 | Deleting a pending/busy track | `pending` may be deleted (its queued job items become `skipped`); `downloading`/`processing` → 409 `track_busy` |
| 22 | Metadata of playlist entries | Re-derived from the full info after download (`needs_metadata`) |

---

## Appendix A: Database schema

SQLAlchemy 2 declarative models in `models.py`, created by Alembic migrations. Timestamps are `DateTime` holding naive
UTC values (`models.utcnow()`). "FK → x (cascade)" means `ON DELETE CASCADE`; "(set null)" means `ON DELETE SET NULL`.

**users**: `id` int PK · `username` text not null, unique, `COLLATE NOCASE` · `password_hash` text not null · `role` text
not null (`admin`|`user`) · `locale` text null (`en`|`de`; null = browser) · `theme` text not null default `dark`
(`dark`|`light`) · `normalize_volume` bool not null default true · `created_at` datetime not null

**invites**: `token` text PK · `created_by` int FK → users (cascade) not null · `created_at` · `expires_at` (created + 7
days) · `used_by` int FK → users (set null) null · `used_at` datetime null

**sessions**: `id` text PK (HMAC hex) · `user_id` int FK → users (cascade) not null · `created_at` · `last_seen_at` ·
`expires_at` · `user_agent` text null (max 300 chars)

**artists**: `id` int PK · `name` text not null · `name_normalized` text not null unique

**albums**: `id` int PK · `title` text not null · `title_normalized` text not null · `artist_id` int FK → artists
(cascade) not null · `year` int null · unique (`artist_id`, `title_normalized`)

**tracks**: `id` int PK · `youtube_id` text not null unique · `title` text not null · `artist_id` int FK → artists not
null · `album_id` int FK → albums (set null) null · `year` int null · `duration_s` int null · `status` text not null
(`pending`|`downloading`|`processing`|`ready`|`failed`) · `error_code` text null · `error` text null · `file_path` text
null · `file_size` int null · `codec` text null · `bitrate` int null (kbit/s) · `loudness_lufs` float null · `gain_db`
float null · `has_cover` bool not null default false · `needs_metadata` bool not null default false · `source_title` text not null · `source_channel` text not null ·
`added_by` int FK → users (set null) null · `added_at` datetime not null · index on `added_at`, `artist_id`, `album_id`

**playlists**: `id` int PK · `owner_id` int FK → users (cascade) not null · `name` text not null (1–100 chars) ·
`description` text not null default `''` (max 1000) · `visibility` text not null default `private`
(`private`|`shared`|`collaborative`) · `cover_path` text null · `source_youtube_playlist_id` text null · `created_at` ·
`updated_at` (bumped on every change incl. track changes)

**playlist_tracks**: PK (`playlist_id`, `track_id`) · `playlist_id` FK → playlists (cascade) · `track_id` FK → tracks
(cascade) · `position` int not null (0-based, contiguous) · `added_by` int FK → users (set null) null · `added_at` ·
index (`playlist_id`, `position`)

**playlist_follows**: PK (`user_id`, `playlist_id`) · both FK (cascade) · `created_at`

**likes**: PK (`user_id`, `track_id`) · both FK (cascade) · `created_at`

**play_history**: `id` int PK · `user_id` FK (cascade) · `track_id` FK (cascade) · `played_at` · `played_ms` int not null ·
index (`user_id`, `played_at`)

**player_state**: `user_id` int PK, FK (cascade) · `state` JSON not null · `updated_at` datetime not null

**import_jobs**: `id` int PK · `user_id` FK → users (cascade) not null · `url` text not null · `type` text not null
(`video`|`playlist`) · `title` text not null · `status` text not null (`queued`|`running`|`done`|`failed`) · `total` int ·
`done` int · `failed` int · `skipped` int (all default 0) · `playlist_id` int FK → playlists (set null) null · `created_at`
· `finished_at` datetime null

**import_job_items**: `id` int PK · `job_id` FK → import_jobs (cascade) not null · `position` int not null ·
`youtube_id` text not null · `title` text not null · `track_id` int FK → tracks (set null) null · `status` text not null
(`queued`|`downloading`|`processing`|`done`|`reused`|`failed`|`skipped`) · `progress` float not null default 0 (0..1) ·
`attempts` int not null default 0 · `next_attempt_at` datetime null · `error_code` text null · `error` text null · index
(`status`, `next_attempt_at`)

Job status rules: `queued` while no item has started; `running` while any item is `queued`/`downloading`/`processing`
and at least one has started or finished; when no item is active any more: `failed` if every non-skipped item failed
(or there are no non-skipped items), otherwise `done`; `finished_at` is set then. Counters: `total` = number of items,
`done` = items `done` or `reused`, `failed` = items `failed`, `skipped` = items `skipped`.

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
Me           User + {locale: "en"|"de"|null, theme: "dark"|"light", normalize_volume: bool}
ArtistRef    {id, name}
AlbumRef     {id, title}
Track        {id, youtube_id, title, artist: ArtistRef, album: AlbumRef|null, year, duration_s, status, error_code,
              error, has_cover, gain_db, added_by: UserRef|null, added_at, liked: bool, can_delete: bool}
Artist       {id, name, track_count}
Album        {id, title, year, artist: ArtistRef, track_count, cover_youtube_id: str|null}
Playlist     {id, name, description, visibility, owner: UserRef, track_count, duration_s,
              cover_youtube_ids: [str] (first 4 distinct tracks with cover), has_custom_cover, followed: bool,
              is_owner: bool, can_add: bool, can_reorder: bool, created_at, updated_at}
PlaylistEntry {track: Track, position, added_by: UserRef|null, added_at, can_remove: bool}
JobItem      {id, position, youtube_id, title, status, progress, attempts, error_code, error, track_id}
Job          {id, url, type, title, status, total, done, failed, skipped, playlist_id, created_at, finished_at,
              user: UserRef}
JobDetail    Job + {items: [JobItem]}
```

Cover image URLs are built by the client: `/api/covers/{youtube_id}?size=120|600`, playlist custom cover:
`/api/playlists/{id}/cover`.

### Auth (`api/auth.py`)

| Method & path | Access | Body / query | Response |
|---|---|---|---|
| GET `/api/auth/status` | public | | `{setup_required: bool}` |
| POST `/api/auth/setup` | public | `{username, password}` | 201 `Me` + cookie; 409 `setup_done` if any user exists |
| POST `/api/auth/login` | public | `{username, password}` | `Me` + cookie; 401 `invalid_credentials`; 429 `rate_limited` |
| POST `/api/auth/logout` | auth | | 204, session deleted, cookie cleared |
| GET `/api/auth/me` | auth | | `Me`; 401 `not_authenticated` |
| GET `/api/auth/invite/{token}` | public | | `{expires_at}`; 404 `invite_invalid` (unknown, used, expired) |
| POST `/api/auth/register?token=` | public | `{username, password}` | 201 `Me` + cookie; 404 `invite_invalid`; 409 `username_taken` |

Validation failures of username/password: 422 `invalid_username` / `password_too_short`.

### Me (`api/me.py`)

| Method & path | Access | Body | Response |
|---|---|---|---|
| PATCH `/api/me` | auth | `{locale?, theme?, normalize_volume?}` | `Me` |
| POST `/api/me/password` | auth | `{current_password, new_password}` | 204; 403 `wrong_password`; other sessions deleted |
| GET `/api/me/sessions` | auth | | `[{id, user_agent, created_at, last_seen_at, current: bool}]` newest first |
| DELETE `/api/me/sessions/{id}` | auth | | 204; 404 `session_not_found` (also for other users' sessions) |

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
| GET `/api/import/jobs` | auth | `?scope=mine\|all` (all: admin only, else 403) | `[Job]` newest first, max 100 |
| GET `/api/import/jobs/{id}` | owner or admin | | `JobDetail`; 404 `job_not_found` |
| POST `/api/import/jobs/{id}/retry` | owner or admin | | `JobDetail`; 409 `nothing_to_retry` if no item failed |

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

### Events (`api/events.py`)

`GET /api/events` (auth), `text/event-stream`. Events (`event:` field, JSON `data:`):

| event | data | Recipients |
|---|---|---|
| `job` | `Job` | job owner and admins |
| `job_item` | `{job_id, item: JobItem}` | job owner and admins |
| `track` | `{id, youtube_id, status}` (status `deleted` on deletion) | everyone |

A comment line `: ping` every 15 s. Progress updates of an item are sent at most once per second per item.

### Tracks and covers (`api/tracks.py`, `api/covers.py`)

| Method & path | Access | Body / query | Response |
|---|---|---|---|
| GET `/api/tracks` | auth | `query`, `sort=added_at\|title\|artist\|album\|duration` (default `added_at`), `order=asc\|desc` (default `desc` for added_at, else `asc`), `artist_id`, `album_id`, `added_by=me`, `status=all\|ready` (default all), `limit` (1–200, default 50), `cursor`, `ids` (comma-separated, max 1000) | `{items: [Track], next_cursor: str\|null}`; `query` uses FTS (prefix match per word); with `ids` all other parameters are ignored and the existing tracks are returned in the given order without paging |
| GET `/api/tracks/{id}` | auth | | `Track`; 404 `track_not_found` |
| PATCH `/api/tracks/{id}` | auth | `{title?, artist?, album?: str\|null, year?: int\|null}` | `Track`; empty title/artist → 422 |
| DELETE `/api/tracks/{id}` | importer or admin | | 204; 403 `forbidden`; 409 `track_busy` while `downloading`/`processing` |
| GET `/api/tracks/{id}/stream` | auth | `Range` header | `audio/mp4`, 200/206; 409 `track_not_ready` |
| GET `/api/covers/{youtube_id}` | auth | `size=120\|600` (default 600) | `image/jpeg`, `Cache-Control: private, max-age=86400`; 404 `cover_not_found` |

Cursor: opaque string (base64 of the offset). Track `artist`/`album` edits use get-or-create by normalized name (album under
the track's artist after the edit); `album: null` removes the album.

### Artists, albums, search (`api/artists.py`, `api/albums.py`, `api/search.py`)

| Method & path | Access | Body / query | Response |
|---|---|---|---|
| GET `/api/artists` | auth | `sort=name\|track_count` | `[Artist]` |
| GET `/api/artists/{id}` | auth | | `Artist + {albums: [Album], tracks: [Track], duration_s}`; 404 `artist_not_found` |
| PATCH `/api/artists/{id}` | auth | `{name}` | `Artist`; 409 `artist_exists` + `"other_id"` in the error object |
| POST `/api/artists/{id}/merge` | auth | `{into_id}` | `Artist` (target); 400 `merge_into_self` |
| GET `/api/albums` | auth | `sort=title\|year\|artist` | `[Album]` |
| GET `/api/albums/{id}` | auth | | `Album + {tracks: [Track], duration_s}`; 404 `album_not_found` |
| GET `/api/search` | auth | `q`, `limit` (default 20, per group) | `{youtube: {kind: "video"\|"playlist"\|"needs_choice", video_id, playlist_id}\|null, tracks, artists, albums, playlists}`; if `q` is a YouTube URL only `youtube` is filled |

Artist/album lists contain only entries with at least one track. Track lists inside artist/album are ordered by
`added_at` ascending. `duration_s` sums `ready` tracks.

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

### Likes, history, player state (`api/likes.py`, `api/history.py`, `api/player_state.py`)

| Method & path | Access | Body | Response |
|---|---|---|---|
| PUT / DELETE `/api/likes/{track_id}` | auth | | 204 (idempotent); 404 `track_not_found` |
| GET `/api/likes` | auth | | `[Track]` by like time desc |
| POST `/api/history` | auth | `{track_id, played_ms}` | 204; 400 `play_too_short` if `played_ms < min(30000, duration_s × 500)` |
| GET `/api/history` | auth | `?limit=50` (max 200) | `[{track: Track, played_at}]` newest first |
| GET `/api/player-state` | auth | | `{state: PlayerState\|null, updated_at: str\|null}` |
| PUT `/api/player-state` | auth | `{state: PlayerState, updated_at}` | `{state, updated_at}` = what the server keeps (the newer one) |

```
PlayerState {queue: [track_id] (max 1000), original_queue: [track_id]|null (order before shuffle),
             index: int, position_ms: int, context: {type: "playlist"|"album"|"artist"|"liked"|"tracks"|"search"|null,
             id: int|null}, shuffle: bool, repeat: "off"|"all"|"one", volume: float (0..1)}
```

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
| `setup_done` | 409 | Setup already happened |
| `invalid_username` | 422 | Username rules |
| `password_too_short` | 422 | Password rules |
| `username_taken` | 409 | |
| `invite_invalid` | 404 | Unknown, used or expired invite |
| `last_admin` | 409 | Would leave no admin |
| `cannot_delete_self` | 409 | |
| `user_not_found`, `session_not_found`, `track_not_found`, `artist_not_found`, `album_not_found`, `playlist_not_found`, `job_not_found`, `cover_not_found` | 404 | |
| `invalid_url` | 400 | Not a URL |
| `unsupported_url` | 400 | URL is not a supported YouTube link |
| `nothing_to_retry` | 409 | Job has no failed items |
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
| `unknown_error` | | Anything else (retried) |
