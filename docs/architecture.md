# Architecture and decisions

What the code does not say by itself: decisions that look like bugs but are not, how parts in different places work together, and
why. Names, fields and limits are in the code; when this document and the code disagree about them, the code is right.

## 1. Product decisions

- **For a closed circle.** Downloading from YouTube violates its terms of service, so nobody gets in without an invite and audio is only
  served to logged-in users. The server may be reachable without a VPN (decided 2026-12-23), behind a reverse proxy with HTTPS
  (`compose.caddy.yaml`, `compose.traefik.yaml` or the owner's own). The only thing for people without an account is the guest page of a public party (§5): no audio, no private tracks, no
  imports.
- **One shared library, plus private tracks.** Everybody sees every shared track and may edit its metadata or replace its source.
  Deleting is for the importer and admins. Playlists, likes, favorite albums, history, queue and settings are per user.
- **A private track exists only for its user,** also admins get "not found" (only totals like the used storage include it). Every
  import has a switch for it; the default is a setting of the user and also counts for the iPhone shortcut.
- **Private songs may be in shared playlists;** everybody else gets the playlist without them, also in counts and covers.
- **A private import uses a shared song that is ready** instead of a second copy. It never loads or changes a shared one, because
  others would notice; an own file is therefore kept next to it instead of overwriting it.
- **Sharing a private track always works; making a shared one private** only for the own import and only while nobody else has it in
  likes or playlists. When both sides have the same source, they become one track.
- **Deleting a user keeps their shared tracks** (`added_by` becomes null, from then on only admins delete them) and deletes the
  private ones. There is always at least one
  admin, and nobody registers without an invite.
- **Following a playlist is not copying:** it stays in sync with the owner. In collaborative playlists others add, reorder and remove
  what they added themselves. A track is in a playlist at most once; adding it again is skipped and counted.
- **Forking a playlist is copying:** a private playlist of one's own with cover and description that never follows the original again. Merging
  only adds and leaves the sources as they are. In both the tracks keep the dates they were added at, so that "newest first" still works.
- **Sorting a playlist is a view,** like in Spotify: the browser remembers it per playlist, what is played follows it, and the arranged
  order stays for everybody. Tracks can be moved only in that one.
- **A playlist was last heard when a song of it was counted while it was playing,** not when the song was heard elsewhere: otherwise every
  playlist with that song would move up. It follows from the context of the plays (section 4), so what the user queued in
  between and parties count for none. Only the listener sees it.
- **The search asks YouTube Music, or regular YouTube or SoundCloud when the user switches to it** for what YouTube Music does not
  have. Matches of Spotify imports come only from YouTube Music. From SoundCloud there are single songs, no sets or profiles. Many
  official songs are encrypted for its own player: the search leaves them out, a link to one says so. Mix lists (`list=RD…`) count as the
  single video, because they are endless and personal.
- **Cutting a track changes it for everybody**, like its metadata, but never loses anything: the whole audio stays on the server.
- **Everybody may change the cover of a song they see,** like its details, and it changes for all. The picture that came with the audio
  stays on the server, so it can always be taken back. An album has no cover of its own: it shows the one of its first song, and changing
  it changes all of its songs.
- **The search by sound needs a second computer, once per song.** The server is small, the models are not. An analyzer listens to the songs
  and brings what it found; searching works without it. Nobody else is involved: neither audio nor search texts leave the
  computers of the owner.
- **Private songs are analyzed only when their user allows it,** because the admin who runs the analyzer could notice them. Until then
  nobody learns that they exist, also not from the progress, which is only shown as totals.
- **Only admins add analyzers:** their results count for everybody.
- **Album and artist downloads create no playlist.** The tracks appear under artists and albums.
- **Spotify imports are reviewed before anything is downloaded.** They are playlists and artists without a later re-sync. Links end at 500
  tracks, CSV files have no limit.
- **Archiving, stopping and deleting an import never deletes a loaded song.** Only songs that never loaded go with it.
- **Only the radio brings songs from outside** (decided 2026-12-23, before that recommendations were not wanted): it begins with a song somebody
  chose. YouTube Music suggests what follows, never what others on this server hear, because that would tell what they hear.
- **The home page suggests only what is in the library** (`suggestions.py`, 2026-12-25), and only from what this user hears and likes, never
  from what others do. The rows stay the same all day: plays count from the next day on, and chance follows from the day and the id.
  Otherwise the page would change under the finger, because it is loaded again after every play.
- **What was heard last is a place, not a song:** the playlist, album or radio the music came from (`home.py`). A song without one counts for
  its album; of loose songs at most three in a row are shown, so an evening with the shuffled library does not push out the rest. Plays from the
  page of an artist only show in the row of the artists.
- **Songs of a radio are borrowed.** They belong only to the listener, are in no list and disappear after 48 hours. A like, a playlist
  or "Keep" makes them normal songs, private or shared like an import. Nothing comes into the shared library by itself.
- **What somebody skips in a radio is only for them,** also hidden from admins, and can be deleted in the settings.
- **Not wanted:** video, splitting mixes by chapters, subscriptions, Subsonic API.
- **Ideas for later:** crossfade on Chromecast, Sonos and DLNA, forking, merging and following playlists without a connection, desktop app for
  macOS, lyrics (LRCLIB), statistics per user.

## 2. Server

- **One process, on purpose.** Active device, presence, reports, topic versions, preview caches and rate limits are in memory, and the
  event bus is in-process. Several workers would break all of them. Blocking work (yt-dlp, ffmpeg) runs in threads.
- **Files are sent without a database connection** (`files.send_file`). A player reads a song as slowly as it plays, and
  would keep an open connection for that long.
- **The number of database connections has no limit** (`db.make_engine`). A request keeps the one of its login while it waits for the
  lock of the player, and whoever has the lock needs one too: with 15 connections, 15 waiting requests stopped the server for 30 s.
  `limit_concurrency` of the web server is the limit. Still nobody may wait for the lock with uncommitted writes: SQLite has one writer.
- **Jobs are in the database.** After a restart `downloading` and `processing` items are queued again.
- **A cover has an id of its own** (`Track.cover_id`, `track_covers.py`): the `youtube_id` for the picture that came with the audio, a
  hash of the content for an uploaded or loaded one. So a new picture is a new address, and no cache, download or player shows the old
  one. Tracks share a picture by having the same id; a file goes when no track shows it and none came with it. Apps from before 2026-12-24
  and the bridges ask with the `youtube_id` of the track and get what it shows now; `?original=true` asks for the picture with exactly
  this id.
- **Covers of YouTube Music are loaded by the server,** but only from the hosts of Google that keep them: the address comes from a client.
- **Originals stay on the server** (`originals.py`). The worker preserves the input under the whole source id with the
  `.original` extension. Only the server can access it because its tags, attachments or additional streams may be private.
  The server measures codec, sample rate, precision, channels and stream bitrate before conversion. If the bitrate is
  missing, FFmpeg counts the bytes of audio packets without artwork and tags. An old AAC
  copy is insufficient to infer any of those values. Database backups exclude all audio files.
- **Two playback formats.** `/stream` returns fast-start AAC/m4a for compatibility, offline files, parties and bridges.
  `/stream.flac` enforces the same visibility and range rules and checks the requested version. A separate file contains
  only the audio stream. FFmpeg copies native FLAC packets or losslessly encodes compatible integer samples. Cuts come
  from the whole FLAC. Local playback prefers downloads, then a supported FLAC stream with an AAC retry. A lost connection
  must not leave a song in AAC: web and iOS forget failed FLAC streams once it is back, Android only retries in AAC while the
  server can be reached. Stream caches distinguish formats, including when both come from the same source id.
- **Artists are merged by normalized name, albums by artist and normalized title.** That is why a single named like an album becomes
  `Title (Single)`.
- **Guests are no part of an artist.** `A feat. B` becomes the artist A and the title `… (feat. B)` (`metadata.split_guests`), whatever the
  source; `A & B` and `A x B` stay artists of their own, because nobody can tell them from the name of a duo.
- **Similar artists are only suggested, never merged by themselves** (`artist_duplicates.py`): one typo can also be the difference
  between two real names. "Not the same" counts for everybody, like the artists themselves.
- **`youtube_id` is the id of the audio, not always of a video:** own files get one made from their SHA-256 in the same form, because
  covers, bridges and apps expect it. Replacing a source changes it, so stream URLs carry `?v={youtube_id}`. Shared streams may be
  cached by a browser per login. Private streams and covers use `no-store`.
- **A cut track has an id of its own** (`cuts.py`), made from the id of the whole audio and the times, so every cache and every download on a
  device notices a new cut by itself. The whole audio stays under `source_id`: for other times, for taking the cut back, and for other
  tracks from the same long video. It is deleted with the last track that needs it (`catalog.own_files`).
- **The same source can exist once in the shared library and once per user.** A conflict would tell that somebody else has the song.
  These tracks use the same files, so files are deleted only through `catalog.own_files`. The second import downloads all the
  same, because being done at once would tell it too.
- **Remembered Spotify matches come only from shared tracks,** and renaming an artist to one that only others have in private joins
  both without a word.
- **A bridge gets private audio only of users who play on it.**
- **The full-text index is written only by `catalog.reindex_tracks` and `catalog.remove_from_index`.** Every path that creates, edits,
  merges or deletes tracks, artists or albums has to call them.

- **Access logs omit queries, party links, invites and session IDs.** Provider URLs can carry signatures, so the server removes
  URLs from log messages and exception text. The initial setup code is deliberately visible to the operator.

### Local imports and recording identification

- **Server-selected inputs** (`scanner.py`). One polling thread reads a folder for one account. File copies use directory
  descriptors and reject symlinks. `scan_entries` records a path hash and file signature. Restarting, discarding a proposal
  or deleting a song leaves that record in place. An unreadable file is recorded as well, otherwise it would be copied
  again on every scan. What a scan finds becomes one job for at most 100 songs.
- **The existing upload queue handles all files.** Scanner uploads carry the configured privacy choice in `auto_private`.
  Manual batch actions and expiry leave these proposals alone. New audio for an existing song needs a decision. A single
  review rechecks the incoming source, visible match and current audio id under a write lock. Playback files change only
  when processing succeeds. A matching original can restore a legacy upload without replacing its working AAC file.
- **Metadata only** (`musicbrainz.py`). The worker reads recording tags and ISRC locally. User-triggered searches send
  the ISRC, then title and artist if that finds nothing, and sort matches by duration. Known different recording IDs prevent a name-only match.
  Disc lookups require explicit server configuration. The server shares a bounded cache and a one-request-per-second
  limit for the [MusicBrainz API](https://musicbrainz.org/doc/MusicBrainz_API).
- **Audio CDs are read where the drive is** (decided 2026-12-25; the server did it for a day): only the desktop app for Linux can. The
  server knows discs, not drives (`api/cds.py`): it asks MusicBrainz for the [disc ID](https://musicbrainz.org/doc/Disc_ID_Calculation),
  loads the cover from the Cover Art Archive and compares the songs with the library like uploads. The songs then arrive as ordinary
  uploads with all their tags, so there is no second way into the library. `only` of the import keeps other waiting files out of it.
- **The decision about a known song comes before the reading.** When the library has another song in its place by the time the upload arrives, it waits
  under "Own music" instead of replacing something nobody was asked about.

### Setup

`setup.sh` is for people who do not want to know Compose, and has no state of its own: it only writes `.env`.

- **One Compose project per computer.** `COMPOSE_FILE` in `.env` names the parts (proxy, import folder, bridge, analyzer), and what needs
  an own block, like a sound card, is a small overlay instead of lines to uncomment. So an update can replace all Compose files, and every
  plain `docker compose` command does the same as the script.
- **It creates bridges and analyzers through the API,** with a login that it ends again. Nobody has to copy tokens.
- **It speaks to a fresh server through the port on loopback,** as the proxy would: a new domain may take hours until it works.
- **Files of the data folder are touched only in a container,** as root or as user 1000. That needs no sudo and is right for rootless
  Docker, too.
- **The link for the first account has its code behind the `#`,** which browsers send to nobody.
- **The Android app comes from GitHub to the server** and from there to the phones, which keep their one place for updates.
- **It has to run with the bash 3.2 of macOS,** and `scripts/test-setup.sh` tests it with stand-ins for `docker` and `curl`.

### Logins and tokens

| Prefix | Opens | Origin check |
|---|---|---|
| Cookie `__Host-bs_session` | everything of the user | yes, writes require the exact public origin |
| Cookie `__Host-bs_party` | a guest's public party | yes, including joining |
| `ba_` (native apps) | everything of the user, as `Authorization: Bearer` | no: a foreign page cannot send the header; cookies are ignored then |
| `bs_` (iOS shortcut) | only `POST /api/shortcut/import` | no |
| `bb_` (bridge) | only `/api/bridge/` | no |
| `bn_` (analyzer) | only `/api/analyzer/`, as long as its owner is an admin | no |

The database stores HMACs of login and API tokens. A party stores a hash of each guest token. HTTPS cookies are Secure,
HttpOnly and SameSite=Lax, scoped to the host with path `/`. Local HTTP development drops the `__Host-` prefix and Secure flag.
The routes that create a browser login always check the origin, even when an Authorization header is present.

Login sessions expire after 30 days of inactivity or 90 days from creation. Changing a password ends other logins and
replaces the current browser cookie. Native apps keep the current bearer because their protocol returns no replacement.
Promotion to admin requires a fresh login. Demotion revokes open invites created by that admin. The server closes affected
event streams. The final checks and writes for setup, logins, password changes, invites and role changes are serialized
with SQLite `BEGIN IMMEDIATE`. Password hashing happens before taking the write lock.

### On the internet

- **The first account needs a code from the log** (`setup_code.py`), because on an empty server whoever comes first becomes the admin.
- **Two limits for logins.** Setup, registration and logins share five attempts per minute per address (IPv6 per /64).
  Login and password checks share 20 failures per account in 15 minutes. A check takes a slot until it succeeds or expires.
  Someone who knows a name can temporarily block new logins for that account. Existing sessions keep working.
- **Only the proxy may name the address of a visitor and the scheme** (`TRUSTED_PROXIES`). Docker requires an HTTPS origin,
  except for `http://localhost`: its port is only open on the own computer, and browsers trust that address.
  The server compares the scheme and Host on every request except the local Docker health check. The bundled
  Traefik and `compose.proxy.yaml` remove the app's host port and trust the proxy's fixed address. An existing Traefik without one gets the subnet of the shared network,
  because its address changes with a restart. The base Compose file accepts private proxy addresses for Caddy and
  host forwarding. A standalone Python process defaults to loopback.
- **Only two passwords are checked at the same time,** the others wait briefly and are then refused: each check takes 64 MB.
- **FastAPI reads the body before it checks the login.** The default is 512 KiB, with 8 KiB for login, guest and password
  requests. Larger limits require `LoginFirstRoute` or a handler that streams the body after checking credentials. The app
  allows 60 seconds between chunks and 30 seconds in total to send a login or party guest request body. This leaves long
  uploads, conversion and event streams usable.
- **`test_every_other_endpoint_needs_a_login` lists what is public.** A new public endpoint has to be added there on purpose.
- **The page loads scripts only from the server itself** (`middleware.py`). Inline scripts, `eval` and foreign hosts are blocked, in the
  browser only: tests do not notice it.
- **Media input is restricted.** ffmpeg reads local files in known containers, limits stream and pixel counts and drops
  metadata from streamed audio. Media paths stay in the audio, cover and upload directories. yt-dlp uses the YouTube and
  SoundCloud extractors and a 1 GiB audio limit. Short links of SoundCloud are asked for their target, which is not opened but
  checked like a pasted link. The Spotify and YouTube Music clients use fixed endpoints, refuse redirects
  and cap catalog responses at 16 MiB.
- **Six incoming audio or model uploads can run at once.** They check the free-space threshold during transfer and validate
  credentials again before storage. Downloads also check space. Conversions, concurrent writers and backups still need room.
- **Bundled Traefik reads a file and has no Docker socket.** Each client address or IPv6 /64 gets 100 requests per second,
  a burst of 300 and 96 simultaneous requests. Loading a library needs many covers, and streams stay open. The app limits
  total concurrency to 256. The single server process and its limits suit small installations.
- **The app container runs unprivileged with a read-only root filesystem.** The data mount and temporary storage are writable.
  Only the build uses uv. Code and installed packages belong to root. New database and backup files are private to the app user.

## 3. Sources that can break

All of these are unofficial and change without notice.

- **yt-dlp** ships with the matching Deno solver from `yt-dlp[default]` in the lockfile. A provider change can require a
  prompt lockfile update and image rebuild. Runtime installation of new code is disabled by default. Only writable installs
  outside Docker can opt into `YTDLP_UPDATES`. In that mode the worker finishes active items before a supervisor restarts it.
- **The images on GitHub have a newer yt-dlp than the lockfile** (`images.yml`): a daily build replaces it when there is a new one that is
  two days old and passes the tests. Nothing is committed for that, so `main` still only gets merges. Who builds from the source has
  the version of the lockfile.
- **YouTube is asked as an Apple Vision Pro first** (the `visionos` client of yt-dlp). Its answers work without the JavaScript challenge,
  which takes Deno five to seven seconds per song on a Raspberry Pi, while the audio takes less than one. YouTube may close this way at
  any time, as it did with `android_vr`. So the default clients load what fails there, and after three such songs in a row they load
  everything for six hours. Blocks, private videos and network errors are the same for every client, so there is no second try.
- **Download pace:** YouTube allows guests about 300 videos or 1000 requests per hour, therefore the pause between download starts. The
  fast client needs two requests per song, the default clients three, so with them the pause is half as long again. After a rest
  three start at once, and the pauses are made up for afterwards: a radio needs its first songs soon. Single songs go before
  playlists, albums and artists. Only network and unknown errors are retried.
- **When YouTube blocks the server, all its downloads wait** (`Brake` in `worker.py`): 15 minutes, then 30, then an hour each time. Then a
  single download shows whether it is over. Every request during a block could make it longer. SoundCloud and own files go on, new
  cookies end the wait. A song that is blocked five times fails, because it may be this video alone.
- **The YouTube search** goes through yt-dlp as well (`ytsearch`).
- **YouTube Music** is read like by its anonymous web client. All users share the IP of the server, so all requests share one limit.
  After a block nothing is requested for minutes instead of retrying: retries make the block longer.
- **Album pages link the music video** of a song when there is one. The tracks are therefore read from the album's playlist
  (`OLAK5uy_…`), which has the album recordings.
- **What of an artist is already imported** (`ytmusic_library.py`) needs the songs of every release, which the list of an artist does not
  contain. The server remembers the songs of releases it reads anyway. For older imports it reads in the background only the releases of
  which the library seems to have something, so the page may complete itself a few seconds later. A song of a single also counts when an
  album has it, as in an import.
- **Spotify** is read with the anonymous token of its embed page and persisted queries of the web player. When imports answer
  `spotify_unavailable`, a new query hash in the environment repairs it without a release. The official API is no option: since February
  2026 it returns playlist items only to their owner, with Premium. Private playlists come in as CSV.

## 4. Playback on several devices

One session per user, one device that makes the sound, all others control it, like Spotify Connect.

- **The server holds the only valid session** (`player.py`). A client applies an action at once and sends the change; the server accepts
  it only for the current `revision`. After a conflict the client loads the session and repeats the user's action once. "Track ended" is
  dropped when the position was moved meanwhile, otherwise repeated, because nobody else would start the next track.
- **Four counters, four questions:** `revision`: is this *change* based on the current state? `seq` within an `epoch` (one server run): which
  *state* is newer? `queue_revision`: must I load the queue again? `position_revision`: was the position set on purpose? The active
  device jumps only when the last one changes, and a late report cannot undo a seek.
- **Playback never starts by itself** after opening or reloading an app.
- **Lost** (closed, or silent for 45 s): pause at the last position, no active device. **Released** (10 minutes of pause): the same
  without a notice, so play on the phone does not start the PC at home.
- **Asleep is not gone.** The system stops a phone soon after nobody looks at it. It then gives paused music up (`leave` with `sleeping`,
  or 45 s of silence), but stays in the list of devices for 10 minutes; only closing the app removes it at once. Nothing can wake it, so
  moving the music there answers `device_asleep`. An app that iOS already stopped cannot say that it is closed.
- **A transfer to another app needs its confirmation;** until then the music stays where it is.
- **Volume belongs to the device** and does not move with the music. iOS reports `null`, because a page cannot set it.
- **After an offline phase** the most recent user action wins. A paused device takes the state of the server, unless it changed something
  and nobody else did.
- **The queue logic exists four times** (web app, server, Android, iOS), because the apps have to work offline. The shared cases keep them
  equal.
- **What the user queues and the context (playlist, album, …) are two parts of one list.** `queued` marks the tracks of the user. They
  play right after the current track, before the context goes on, and stay when another context starts. Shuffle leaves them alone, and
  repeat does not play them again. It is one list in playing order so that speakers, which only know "next", play it
  correctly. A client that goes round and only sends the index gets it with an extra revision, in which the server dropped what was queued.
- **Shuffle is a switch that stays on** until the user switches it off, also when another context starts, and it works before anything
  plays. "Play" of a list then begins with any of its tracks; a tapped track begins and all others of the list follow mixed. Only a radio
  switches it off, because it begins with its own song and the server continues it in order.
- **The apps shuffle by pure chance, and the server puts the order right** (`shuffle.py`, since 2026-12-25): what was heard in the last 14 days
  tends to come later, and an artist does not follow itself if that can be avoided. So the music starts at once and without a
  connection, and there is one copy of these rules instead of four. The new order comes as a second revision. The next track stays
  unless it is of the same artist, because the app may have loaded it. Similar sound was left out on purpose: it would put alike songs in blocks.
- **The smart shuffle is the third mode of the button** (`smart_shuffle.py`): the server adds a song of the library after every few of the list,
  three unless the user sets another number (`smart_shuffle_every`). Only in playlists and the liked songs, because an album or
  an artist is complete as it is; there the button has two modes. Nothing comes from outside, that is what the radio is for.
  Some songs of the list are asked what goes with them (`mood.fitting`). Without an analyzer only the order is better.
- **A suggestion has no mark of its own:** it is what is neither queued nor in `original_queue`. So it is gone when shuffle is switched off, except
  while it plays. Whoever adds it to the list puts it into `original_queue` as well (`acceptSuggestion`, only in the apps).
- **Suggestions come after the answer to the app,** because finding them takes a moment and must not hold the lock of the sessions.
- **A play is counted once**, by the side that makes the sound; for speakers by the server.
- **A play remembers its context** (`PlayHistory.context_type`), except for what the user queued. The app sends it, because a play without a
  connection arrives when something else is playing. For older apps the server looks at the session. Plays of a party have none.
- **No gaps between tracks.** A browser needs up to 100 ms from `play()` to the first sound, and `ended` comes after the last one. So the
  web app starts the next track that much earlier in its second element and learns the time from every start (`player/gapless.ts`). Media3 and
  the `AVQueuePlayer` do it by themselves. Speakers of a bridge get the next track in advance (§7). The PWA on an iPhone (one element) still has a gap.
- **A crossfade needs two players,** also in the native apps. When it begins the two change places and the session is at the next track already, so
  the end of a track that fades out belongs to nobody any more.

### Live data

- One event stream per app, normal requests for everything else. `sync` is the complete state, everything after it a change. No event is
  lost silently: a full queue ends the stream, and the next `sync` repairs the rest.
- **The ping is an event, not an SSE comment,** because `EventSource` hides comments and dead connections. The answer to it
  (`/api/events/alive`) proves that the app runs. An open connection proves nothing. Answering events also works in background tabs, whose
  timers browsers slow down.
- Requests have time limits: on a connection that died silently they would never end and would block all others.
- `likes`, `history`, `me` and the player never reach other users, not even admins.

### iOS (in the browser)

- Only one `<audio>` element and no preload: iOS allows `play()` without a tap only on an element that was started by a tap. So there is no
  crossfade either.
- `audio.volume` is read-only, so no normalization. Web Audio is not used, because it can break playback in the background.
- ±10 s handlers of the media session are left out: they would replace previous/next on the lock screen.
- A web app has no share target there, hence the shortcut with its own token.
- The area behind the status bar is always dark, because iOS draws white text there.

### Offline

- A download is a live copy of a playlist, an album, a single song or the liked songs and belongs to the device, not to the account.
  Logging out keeps it, another user logging in deletes it. The sync runs only while the app is open; only the Android and the iOS app go on
  when they are closed. A song stays as long as one download wants it.
- The service worker skips automatic caching of private covers. An explicit offline download keeps its cover on the device.
  Clearing downloads on an account change also clears the cover cache. The PWA has a separate cache for selected offline API
  answers, cleared on login and logout. It never includes invites, token creation or the list of sessions.
- **The user may choose a folder for the songs** (`offline/places.ts`, `SongPlace.kt`, `SongFolders.swift`), for example on another drive. It
  is only a storage location: files keep their YouTube id as name, covers and lists stay in the app, and the choice belongs to the
  device. The app makes a folder of its own, "Homejam", in what was picked, and a second one when there already is one: whatever is
  in it may be deleted, and two apps in one folder would delete each other's songs.
- **Changing the folder moves the downloads song by song.** New songs go to the current place at once, earlier places stay readable until
  they are empty, so a move may be interrupted, runs in the offline mode too, and loses nothing when the new place is full.
- **A folder that cannot be reached is waited for:** no downloads elsewhere, and nothing is given up. Only on iOS a download that ends
  while the folder is closed goes to the app first and moves later.
- **The browser** can only do it with the File System Access API: Chromium, not Firefox or Safari. The service worker reads the folder
  (`downloadFolder` in `pwaCaching.ts`), so the address of a song is the same everywhere. After a restart Chromium may want a click
  before it opens the folder; the desktop app does not, because `main.ts` answers the check of the permission.
- **The offline mode is a switch per device, not per account** (`offline/mode.ts`). `online` is false in it, so it is the same as having no
  connection, except that nothing asks whether the server is back. Everything that makes requests by itself is stopped at its source:
  `lib/api.ts`, the probe, the event stream, the service worker, in the Android app `Api.kt` and in the iOS app `NetworkGate`. Whoever adds a
  `fetch` elsewhere has to ask `offlineMode`. The only thing left is the browser itself, which looks for a new `sw.js` when the page loads.
- **Switching it on says goodbye first** (`PlayerSync.part`): other devices see at once that this one is gone, and what is heard until it is
  switched off counts as the successor of that state. It also leaves a party.
- **The Android and the iOS app download only over Wi-Fi** unless the user allows more, because one playlist can use up a data plan.
  What counts is whether the network has a data limit, so a hotspot waits as well. The web app cannot do it: Safari does not tell the kind of
  the network.
- **The apps keep what they streamed,** up to 1 GB (`StreamCache.kt`, `RecentSongs.swift`), as browsers do by themselves. It is no download:
  the system may delete it, and the offline mode does not use it. It holds private songs too, despite their `no-store`, because the folder
  belongs to the app, and logging out empties it.
- **On iOS the cache keeps only the next AAC song in the queue.** `AVPlayer` does not hand out what it streams. The next
  AAC song is loaded as a file in the second half of the current one and then played from it. FLAC streams use the native player directly. Reading along with a resource loader would put
  every start of a song at risk.
- **Without a connection the downloads answer the requests of the pages** (`offline/answers.ts`, `OfflineLibrary.swift`, `OfflineLibrary.kt`), so pages need no
  second way to load. Lists contain only what is here; playlists and albums stay complete, with the missing songs grayed out. One failed request
  is not enough for that: the server must really be gone.
- **Likes and changes of playlists wait on the device as well** (`offline/sendChanges.ts`, `ChangeOutbox` in Swift and Kotlin): adding, removing and
  moving songs, making, renaming and deleting playlists. The last word about a like, a song in a playlist or an order counts, the rest is dropped.
  Later they are sent in their order. What the server refuses then is left out with a message, because it would block everything after it.
- **Pages know nothing of what waits.** It is worked into the JSON of every answer (`offline/changes.ts`, `Changes.swift`, `Changes.kt`), no matter whether
  the server or the downloads gave it. What the server said is stored without it, otherwise it would count twice.
- **A playlist made without a connection has a negative id** until the server gives it one; open pages and later changes find the new one. The player
  remembers no context for it, because the server would refuse the play. The request to make it has a key, so that a lost answer does
  not make two.
- **An order made without a connection does not undo what others did meanwhile:** songs they removed stay away, songs they added stay at the end.
- **Plays without a connection wait on the device** (`playOutbox.ts`, `PlayOutbox.kt`, `PlayOutbox.swift`) and arrive with the time they
  were heard at. The server knows a play by user, song and time, so sending it again after a lost answer does not count twice.

## 5. Parties

Several users share one queue, and any of their devices can play it at the same time. `party.py` holds the party, `frontend/src/party/`
shows it.

- **A party is not a session of a user.** Joining pauses the own session, which is there again unchanged after leaving. `PlayerHub` is
  keyed by user throughout, so `PartyHub` stands next to it and shares its lock. A user is in one party at most.
- **The server is the clock.** It says at which moment position 0 of the track is heard (`start_at_ms`), and changes the tracks. No
  device is in charge: any phone may go to sleep or leave. Without a speaker the music pauses.
- **Speakers follow, they never report.** A page measures the clock of the server (`clock.ts`) and corrects itself with small changes of
  the speed or, further away, a jump (`follower.ts`, `PartyPlayer.kt`, `PartySound.swift`). Speakers of a bridge only jump from 0.7 s on, so
  they are less exact. A hidden page keeps to tiny changes of the speed: it may be put to sleep in the middle of one, and the music would run
  away until somebody looks at it again. The delay behind the browser (Bluetooth) cannot be measured, hence the slider per device. A delay that is the same for
  all would not help: it moves everybody and leaves the difference.
- **Matching by ear:** the music waits and every page that is a speaker ticks, each with its own slider. The ticks are an AAC file on the
  timeline of the party (`scripts/tick.sh`), not a generated beep: only what takes the way of the music also fits the music. The
  Android app plays the same file (`res/raw/tick.m4a`). Speakers of a bridge do not tick.
- **`currentTime` of Firefox moves in steps of about 30 ms,** so the upper end of many samples counts, not their average. In a test
  with two browsers on one computer the sound was usually less than 20 ms apart, and up to 65 ms right after a start.
- **In the web app the player store shows the party** (`role: "party"`), so every part of the player works unchanged. The actions of the
  store become commands. They name the entry they mean: two people who skip at once skip one song, and nobody overwrites the queue
  of the others.
- **Tapping a song adds it** behind what others added and before the queue the host started with. It never replaces the queue.
- **Shuffle, repeat and crossfade belong to the party** and begin as the host had them; the own settings stay. There is no smart shuffle, and
  what the host heard lately does not count in the order, only the artists. Shuffle and repeat follow the
  rules of the own queue: what people added keeps its order and is not repeated. Only when nothing else is left it is, otherwise the
  buttons would do nothing in a party that began with an empty queue.
- **The server plans every change of tracks in advance** (`PartyHub._plan`: next entry and overlap), because a speaker that hears of it
  afterwards can neither fade nor go on without a gap. Speakers change by themselves at that moment and ignore the old track the server
  may still name. Speakers of a bridge whose sound the bridge makes itself fade as well. The others cut to the next track, and when there
  are only such ones the party does not overlap at all.
- **Everybody may do everything with the queue and the playback.** Only the host removes people, opens the party for guests and ends it.
  When the host leaves, whoever has been there longest takes over. After 12 hours without music the party ends.
- **Internal or public.** Only invited users see a party; everybody in it may invite. The host can add a link with a QR code. Whoever has it
  gets a small page without an account, also without a name, to add songs: at most 5 waiting ones, only the own ones can be removed.
- **Private songs cannot be in a party,** not even for the user they belong to.
- **A play counts for all users in the party,** also when their own device is silent; the server counts.
- **A party survives a restart of the server.** Pages play on meanwhile and stay speakers when they come back within 45 s.
- **The iOS app follows with its own port** (`PartySync.swift`, `PartySound.swift`, see [ios-app.md](ios-app.md)). It does not tick when speakers are
  matched by ear: it is silent meanwhile, and only has the slider.

## 6. Radio (`radio.py`, `radio_rules.py`, `mood.py`)

- **The app plays the song, the server adds the rest.** A browser only starts the sound inside the tap, so the app plays the song at
  once with the context `radio` (its id is the track) and asks for the radio in a second request. The server only touches the queue
  while the session has this context. Whoever plays something else thereby ends the radio; pausing stops the loading.
- **A user has up to ten radios, but only the one that plays goes on.** They stand among the playlists until the user hides them; a
  switch in the settings (`show_radios`) takes all of them away. A hidden one plays on, comes back when it is started again,
  and is the first to go when there are too many. Starting a radio again replaces the one of the same song.
- **A radio always begins with its song:** on its page, and in the queue when somebody goes on with it. That song is not one of the
  entries, and it is not deleted while the radio exists, even if another radio had only borrowed it. What the user queued plays right
  after it, before the songs of the radio.
- **An app that goes on with a radio puts only what is `ready` into the queue,** and what the user picked (`radio/actions.ts`, `Radio` in
  `Models.kt` and `Models.swift`). Songs of the library that still wait would otherwise fill the queue, and nothing new would be
  loaded. The server notices what the app put there (`_take_from_queue`), and the entries are kept in the order they play.
- **Songs go to the end of the context, not to what the user queued,** which stays first. Only the server applies this rule
  (`queue_rules.extend_context`), so the apps have no copy and `queue-cases.json` no case of it. It also drops what played long ago.
- **Three songs in advance, and those that are there may overtake.** A download takes at least the pause between two of them. A song
  that is already there therefore always follows the current one, even if it was suggested later. If the queue ends all the same, the
  music goes on by itself when the next song arrives.
- **An own file has no id that YouTube knows,** so its song is searched first, with the rules of the Spotify matches. Without a good
  match only the songs of the library that go with it are asked for, and without those there is no radio: one for another song would be
  worse. Private files are never searched, because their titles would leave the server.
- **YouTube is asked for several songs, not only for the first one** (since 2026-12-25). About a little known remix it knows nothing: the radio of
  a sad techno edit was full of party remixes. So it is also asked for the radios of three songs of the library that go with the
  first one, and of the last two that the user heard in this radio. What several of them suggest comes first. The first song counts most,
  but little if it has no album (then YouTube Music hardly knows it) or if the user chose another mood.
- **Sound alone is not enough for that.** The fingerprints of MuQ-MuLan hear the genre: next to sad techno they put party techno, too. Two
  directions among the same fingerprints, happy to sad and calm to hard, tell the mood apart. They are made of texts once
  (`scripts/mood-axes.py`) and are part of the code, so the server loads no model for them. The genre stays first, because with more
  weight on the mood sad techno became dark rap. The vectors of the descriptions did not help: next to the sad song they put a party song.
- **Radio songs are not analyzed before they play.** That would need a computer that always runs (decided 2026-12-25). So their mood is only as
  good as the songs YouTube was asked for. Songs of the library are known, and what sounds like something else is left out.
- **Skipping works through where a song came from,** because nobody has listened to it: songs of the same artist and of the same source
  move back, and after a song that was heard forward. After three skipped songs in a row, and after another mood was chosen,
  all that waits is replaced. What is in the queue already leaves it only when the first new song is there, so there is no silence.
- **A mood can only be chosen when an analyzer knows the first song** and at least 30 others. Otherwise the apps do not show the choice.
- **What users uploaded to YouTube is left out:** there the uploader stands in the place of the artist.
- **The same title counts as the same song,** also by another artist: a cover cannot be told from another song with this name.
- **The same hits come back in every second radio,** hence everything that was heard or skipped in one stays away for 14 days, not only
  what was skipped.
- **When YouTube blocks,** songs that sound alike play instead, or else songs of the artist and liked ones. The page says so.
- **A song counts as skipped when the user goes on before it counts as heard.** Pauses, errors, another device and another playlist say
  nothing. It is remembered by the id of the video, because the track is usually deleted soon.
- **Jobs load the songs like imports,** so they share the pace, the retries and the recovery after a restart. No list shows these jobs,
  and they are deleted when they are done.
- **"More songs" adds one more round to the list,** as often as the user likes and also while the radio does not play. It looks through more
  pages than the radio does by itself and does not wait for the pause after an error. The songs are loaded only when it is their turn.
- **"Keep all" and "Make a playlist" mean the whole list,** also what was skipped and what is only suggested (decided 2026-12-24). The missing
  songs become one normal import, visible among the downloads, and the entries of the radio point to its tracks: the radio plays
  them as they arrive and loads none twice. The worker takes these imports before albums and playlists, otherwise a radio that plays
  would fall silent behind a large one. The playlist is a copy; the radio stays.
- **A song that is kept while the library has the same one stays private.** Joining the two would exchange the track that is playing.
- **In lists `in_library` instead of `visible_to`:** a borrowed song may be played, liked and opened, but nobody has it.
- **All apps begin a radio the same way** (`startRadio` in `store.ts`, `QueueRules.kt` and `QueueRules.swift`, cases in
  `queue-cases.json`): the song goes on when it plays already, and what the user queued stays. The server has no copy of this rule.

## 7. Bridge (`bridge/`)

The server cannot reach the speakers, and the speakers know neither the login nor a VPN. The bridge runs at home, connects
**outwards** and passes the audio on under secret, expiring addresses.

- Every `load` has a new `play_id`; reports with an old one are ignored, so a late "ended" cannot skip a track. For some seconds after a
  command contradicting reports are ignored as well.
- The active speaker and its `play_id` are in the database: music on a speaker survives a restart of the server.
- **The server names the next track in advance** (`next`, `OutputHub._offer_next`), with a `play_id` of its own, and names another one when the queue
  changes. The speaker goes on by itself, and the first report with the new `play_id` tells the server that the session is there now.
  When the user did something in the same moment, the session is right: the speaker gets the track it should play. A speaker that does not go
  on reports "ended" as before. Bridges say which outputs can do it (`follows`, `fades`), so old and new ones fit together.
- **Only `local` and `snapcast` can crossfade,** because there the bridge makes the sound (`mixer.py`): it decodes both tracks and sends one
  continuous stream. The end of a track is only known once it is decoded, therefore it decodes 20 s ahead. It also cuts off the silence with
  which AAC fills its last frame. Without a crossfade there is no gap at all.
- **Chromecast, Sonos and DLNA load the next track themselves** (a queue of two, `SetNextAVTransportURI`). How short the gap gets depends on the device.
- Speakers may be in several accounts; whoever starts last takes over. Only groups made in the speaker's own app are used.
- Volume normalization only for `local` and `snapcast`: elsewhere it would move the real volume of the speaker with every track.
- Audio addresses end in `.m4a` with `audio/mp4`, because some speakers judge by the ending. DLNA devices that do not list it get MP3.
- **Snapcast:** every playing speaker gets its own stream, so different people hear different music. ffmpeg decodes and the bridge sets the
  pace, because snapserver reads far ahead when it can. The position is what is heard, so a change of tracks is reported later than it is sent.

## 8. Desktop app (`desktop/`)

An Electron window around the web app of the server, which knows nothing about it except `window.homejamDesktop`. That interface exists
only on pages of the server, and the main process checks the sender of every message. Closing the window only hides it, so the computer stays
a device; quitting gives the device up at once. When Windows shuts down there may be no time for that, and the server notices the closed
stream instead.

**Updates for Linux** come from the latest release on GitHub, not from the own server like the Android app: pacman cannot log in, and
Android checks a signature, while the updater of the AppImage only checks a hash from the same place. Whoever controls the account on GitHub
can therefore change the AppImage, but not the pacman package, whose key is only on the computer that publishes. Most changes need no update,
because the window shows the web app of the server.

- **The pacman package never updates itself.** It would have to ask for the password and go around the signatures of pacman.
- **The AppImage replaces its file only when it quits,** so no music stops, and keeps its name, so autostart still finds it.

**CDs** (`cd.ts`, Linux only) are read with `cd-paranoia` and packed with `flac`, as programs of their own. The page asks for one song after the other,
gives the tags and the cover along and uploads the file (`cd/ripper.ts`), so the main process needs no login. It
never takes a path or a device from the page.

- **`cd-paranoia -X` gives up at a skipped sector,** and the length of the file has to fit the table of contents. A song is right or missing.
- **pacman installs the programs for its package, the AppImage brings its own,** built static from pinned sources (`tools/Dockerfile`):
  those of a distribution may need a newer processor or C library.
- **`HOMEJAM_CD=/path/disc.cue`** reads the image of a CD instead of a drive, to try everything without one.

## 9. Android app (`android/`)

Native: Kotlin, Compose and Media3 (decided 2026-12-23; before, it was a WebView around the web app). What is needed every day is in the app.
The review of Spotify imports, uploads, cutting, the admin area, invites and the pairing of speakers stay in the web app, and the app opens
the browser for them.

- **`App` lives as long as the process, `Account` as long as the login, the window only shows them.** So there is one session with the server
  (`PlayerSync`), no matter whether the window is open; nothing is handed over.
- **The player has the whole queue** (`PlayerCore`), so that Media3 changes tracks without a gap and also while the phone sleeps.
  `PlayerEngine` keeps it and the session the same: a change of the session is played, and "the track is over" becomes an action of the session.
  Which track comes next is decided only by `QueueRules`. When that is another one than Media3 took, the player follows.
- **The buttons of the notification and of headphones are actions of the session,** so they also work in a party. What the system does (a
  call, another app, unplugged headphones) is told apart from them: after a call the music goes on by itself.
- **In a party** the player also has the whole queue and changes tracks by itself; `PartyPlayer` compares its position with the clock of the server
  ten times a second. Below 250 ms it plays 2 % faster or slower for a while, above that it jumps. It learns how long this phone needs from "play" to the
  sound. In the emulator it was mostly less than 15 ms off.
- **Paused in the background** the app stays a device for ten minutes, like the notification. Then it closes the
  stream and says goodbye. When it only showed another device it does so after 8 s, but `sleeping`, so that it is in the list for
  ten minutes as well. Swiping the paused app away removes it at once.
- **The volume** is one of the app, multiplied with the one of the phone, so that other devices can set it. While another device plays, the
  buttons of the phone set the volume of that one.
- **The colors change only while drawing.** Every cover fades the whole app for 700 ms; if the interface read the colors while composing, it would be
  composed again for every frame. So text, icons and grounds come from `ui/Components.kt`, not from Material.
- **Gestures** (`ui/Gestures.kt`): a swipe begins only when the finger clearly moves that way, so lists scroll without swiping their rows. A node with a
  gesture must not disappear while it is touched: Compose then also ends the touches of everything in it.
- The downloads have the format that the web app wrote for the old shell (`state.json`).
- The login is a token of its own (`ba_…`) in the private storage of the app, which is in no backup. It goes only to the own server, and no
  redirects are followed.

- **Updates come from the own server** (`update/AppUpdate.kt`, `api/apps.py`): the app talks to nobody else, and server and app fit together. The
  system installs only what has the package and the key of the installed app, so a wrong file on the server does no harm. The app asks for
  the newest version again right before it loads: the file may have changed since the hint appeared. From Android 12 on the system
  usually installs without a question, but not always, so its question has to work as well.

### Ringtone

- **A ringtone is a file of its own** in `Ringtones/Homejam` of the phone (`ringtone/Ringtones.kt`), so it rings without the server and
  can also be picked for a single contact. The app never deletes one, because it cannot know who still uses it.
- **Only from Android 10 on:** before that an app needs access to all files of the user to put one there. Changing the ringtone needs a
  permission that only a page of the system settings gives; the app goes on by itself when the user comes back from there.
- The part is cut on the phone by copying the packets of the audio, so it also works with a download and without a connection.

### Changing the server

Settings → Account in every app. Android and iOS delete their downloads and the last session once another server is connected, because ids
of users, tracks and playlists mean something else there. The web app belongs to its server, so there it only opens the address of the other
one: it cannot check it first (the page may talk only to its own server), and an installed PWA keeps starting with the old one.

## 10. Search by sound (`sound.py`, `analyzer/`)

- **Two models, because they are good at different things** (compared on 2026-12-23 with 200 songs and 20 texts in German and English):
  MuQ-MuLan hears genre and instruments; MOSS-Music writes a card about the song with mood, lyrics and fitting situations, and
  Qwen3-Embedding compares the card with the search text. Alone the cards are worse at genres, and alone MuQ-MuLan is weak
  at texts like "driving alone at night in the rain". Without a graphics card there is only the first one.
- **Not taken:** CLaMP 3 (understands German less well), `larger_clap_music` (its published weights give every text the same vector), and
  larger embedding models that were not clearly better. MUUNE looked best on paper, but has no published weights.
- **MuQ-MuLan is only licensed for non-commercial use** (CC-BY-NC 4.0). MOSS-Music and Qwen3-Embedding are under Apache 2.0.
- **A fingerprint belongs to the audio (`youtube_id`), not to the track.** So a cut or a new source is analyzed again by itself, and the same
  song in private and shared is analyzed once.
- **The analyzer always calls.** It reserves some songs for ten minutes. Reservations are only in memory, and it gets its own ones
  back: killing either side costs at most the song it was at. A result that comes twice or late replaces the first.
- **New songs first, and the quick model before the slow one,** so that a new song is found within a minute while the cards of an old library
  take a night. A full graphics card only delays; it is not a failure of the song.
- **The server compares by standard scores among the songs the user sees.** The cosines of the two models have different ranges, so they cannot be
  added directly; and a score that knew the private songs of others would tell something about them.
- **The halves for search texts come from the analyzer** as ONNX files with 8 bits, because making them needs PyTorch and many GB. They
  run in a process of their own (`text_worker.py`) that ends after ten minutes without a search. That gives the memory back (1.7 GB), keeps
  the computing behind the music, and a processor that cannot run them takes down only the search. They need no AVX2 (tried in an emulated
  Ivy Bridge).
- **onnxruntime reports to Microsoft by default.** `ORT_DISABLE_TELEMETRY` has to be in the environment before it is loaded; its own function
  comes too late. Whoever starts it somewhere else has to do the same.
- **A model is a key with a version.** After a change the old fingerprints stay in use until the new model knows the same songs and has its text
  half. Vectors of different models are never compared.
- **Everybody who sees a song can read its description and write another one** ("Edit" → "Analysis", `descriptions.py`), because the one of the
  analyzer is sometimes wrong. A text of a user counts until it is taken back, also after a new analysis. It belongs to the track and not to
  the audio like a fingerprint: somebody else may have the same audio in private.
- **The server turns the text of a user into a vector itself,** in the background after the change, with the half for search texts. While that is
  missing the text waits, and the next search by sound tries again. The descriptions only count once an analyzer has described a song.
- The description of the analyzer is kept because it takes hours to make: another text model could use it again.
- The code of MOSS-Music is copied into the analyzer from its repository. The copy next to its weights computes something else.

## 11. Not yet tried on real devices

- iPhone: controlling with the screen locked, commands in the background, transfer to an iPhone, waking up after 5 minutes of lock.
- Chromecast, Sonos and DLNA: play, seek, volume, groups, takeover by the speaker's own app, and whether they go on to the next track by
  themselves. Snapcast and the local output were measured with a real snapserver and mpv, not on a Raspberry Pi.
- Offline mode: Android and iOS, especially switching it on while a song that is not downloaded plays.
- Android phone: everything beyond the emulator, especially how the gestures and their vibration feel, Bluetooth, crossfade, and switching
  between Wi-Fi and mobile data.
- Parties: two real devices in one room, Bluetooth, an iPhone as a speaker, a phone with the screen locked, speakers of a bridge.
- Search by sound: time and memory on the real server, a library of thousands of songs, the analyzer in Docker with a graphics card.
- Android: a song as the ringtone, also on phones whose maker changed the settings, and its preview while music plays.
- Radio: two hours without a break on the real server, also with a locked phone, and whether YouTube puts up with it.
- Windows: the desktop app ran only in Wine. Tray, media keys, sound, shutdown and an update while the app runs are open.
- CDs: a real drive, scratched discs, and discs with data after the music. Tested with images only.
- Desktop app for Linux: the first real update from GitHub, with pacman and with the AppImage.
