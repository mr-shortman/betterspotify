<img src="assets/icon.svg" width="64" height="64" alt="">

# Homejam

Self-hosted Spotify-style music streaming for a household or circle of friends. Search YouTube Music and download songs,
albums or whole artists, upload your music, watch a local folder or import audio CDs with the desktop app. The server keeps original files and
streams FLAC or AAC to the browser, installable PWA, desktop and phone apps. Private songs are only visible to their owner.
How it works and why: [docs/architecture.md](docs/architecture.md). Look: [docs/design.md](docs/design.md). For coding agents:
[AGENTS.md](AGENTS.md).

> Private use in a closed circle only. Downloading from YouTube violates YouTube's terms of service.

## Development

Requirements: [uv](https://docs.astral.sh/uv/), Node 24 + pnpm 11, ffmpeg/ffprobe on `PATH`, Deno (only for real YouTube
downloads).

```sh
cd backend && uv sync                 # Python 3.12 venv with all dependencies
cd frontend && pnpm install
```

Run locally (two terminals):

```sh
cd backend && PUBLIC_URL=http://localhost:5173 DATA_DIR=./data uv run python -m homejam   # API on :8000
cd frontend && pnpm dev                                                                          # UI on :5173
```

The code for the first account is in the output of the server. `PUBLIC_URL` must be the URL the browser uses (here the Vite dev server, which proxies `/api` to :8000), otherwise the
Origin check refuses requests.

Checks (must be green before a change is done):

```sh
scripts/check.sh            # backend, bridge and analyzer: ruff format check, ruff, mypy, pytest · frontend: tsc, vitest, build · desktop: tsc, vitest · android: unit tests, lint, build (only with an Android SDK)
scripts/check.sh backend    # or only one part: backend, frontend, bridge, analyzer, desktop, android
```

## Repository layout

| Path | Content |
|---|---|
| `backend/` | FastAPI app (`src/homejam`), Alembic migrations, pytest tests |
| `frontend/` | React + Vite SPA, PWA |
| `desktop/` | Desktop app for Linux and Windows: Electron around the web app |
| `ios/` | Native iOS app (SwiftUI), built on GitHub, installed by cable ([docs/ios-app.md](docs/ios-app.md)) |
| `bridge/` | Program for the home network that plays on speakers (own Python package and image) |
| `analyzer/` | Program for a stronger computer that listens to the songs, for the search by sound (own Python package and image) |
| `android/` | Native Android app (Compose, Media3) ([android/README.md](android/README.md)) |
| `docs/` | Architecture with its decisions, design system |
| `tasks/` | Workflow for small local models: task files and scripts ([tasks/README.md](tasks/README.md)) |
| `scripts/check.sh` | All checks |
| `scripts/icons.sh` | Renders the PNG icons from `assets/icon.svg` |
| `scripts/tick.sh` | Makes the sound for matching the speakers of a party |
| `.pi/` | pi commands of that workflow, and extra rules that only small models get |

## Deployment

Use a current Docker Compose with [`!reset` support](https://docs.docker.com/reference/compose-file/merge/) and HTTPS
through a domain [on the internet](#on-the-internet) or [Tailscale](#with-tailscale).

1. For a **new installation**, create a private directory for the data and copy the example environment file.

   ```sh
   sudo install -d -o 1000 -g 1000 -m 700 data
   cp .env.example .env && chmod 600 .env
   openssl rand -hex 32   # paste into SESSION_SECRET
   ```

   Set `PUBLIC_URL` to the exact HTTPS origin users open, such as `https://music.example.com`. Give the app its own hostname.
   The standard Docker image runs as UID/GID 1000. With user namespace mapping, use the corresponding host IDs for `data/`.
   On an existing installation, keep the current secret and data, and check their ownership and permissions.

2. Start it as described in one of the next two sections.
3. Open `PUBLIC_URL` and create the first account, which is the admin. The page asks for the setup code from the log, so that nobody
   else can be faster:

   ```sh
   docker compose logs homejam | grep "Setup code"
   ```

Everybody else needs an invite link of an admin.

### On the internet

Point the DNS record of the domain (`A`, and `AAAA` if you have IPv6) to the proxy. Expose only TCP 80 and 443 and, for HTTP/3,
UDP 443. Keep port 8000 private. Only one proxy can bind port 443. If switching from Tailscale Serve, turn it off first
(`sudo tailscale serve --https=443 off`).

Choose **one** of the following setups. Set `COMPOSE_FILE` in `.env` so updates use the same files as the initial deployment.
The examples use the Linux path separator.

#### Bundled Traefik

Set `COMPOSE_FILE=compose.yaml:compose.traefik.yaml`. Traefik handles certificates and redirects to HTTPS. The app has no
published ports. The two containers use `172.30.250.0/29`, with Traefik at `.2` and the app at `.3`. If this overlaps an
existing network, set `TRAEFIK_NETWORK_PREFIX` to the first three octets of an unused private subnet.

#### Existing Traefik in Docker

Use a dedicated Docker network shared with Traefik. Give Traefik a fixed IP on it. Put the **actual network name and
Traefik IP** in `.env`. For example, on a network named `music-proxy` with the proxy at `172.30.251.2`, use

```dotenv
COMPOSE_FILE=compose.yaml:compose.proxy.yaml
PROXY_NETWORK=music-proxy
TRUSTED_PROXIES=172.30.251.2
```

In the existing proxy, route the HTTPS host to `http://homejam:8000`. This setup only connects the app to the network.
Configure TLS, redirects and limits in your proxy. [docker/traefik.yaml](docker/traefik.yaml) shows the file-provider route,
per-address limits and TLS options. Adapt the hostname, entry point and certificate resolver to your installation.

#### Bundled Caddy or a proxy on the host

For [Caddy](https://caddyserver.com), set `COMPOSE_FILE=compose.yaml:compose.caddy.yaml`. It obtains and renews the certificate.
For a proxy running directly on the host use just `compose.yaml`, forward to `127.0.0.1:8000` and set `TRUSTED_PROXIES` to
the proxy address as seen by the app, usually the Docker bridge gateway.

#### Proxy settings and first start

For your own proxy, check the following settings.

- Preserve the public `Host`, set `X-Forwarded-Proto: https` and replace incoming `X-Forwarded-For` with the visitor's address.
  Leave Traefik's `forwardedHeaders.insecure` off. If there is a trusted load balancer in front, configure its exact IPs.
- Pass through range requests and stream `/api/events` and `/api/bridge/events` without buffering. Allow up to 1 GiB per
  audio file and 2 GiB for analyzer models. Traefik's [read timeout](https://doc.traefik.io/traefik/reference/install-configuration/entrypoints/)
  covers the entire request. The bundled configuration allows one hour for HTTPS uploads.
- Keep shared caching off and exclude credentials, query strings, invitation URLs and party links from access logs.
  Keep the Docker socket and the Traefik dashboard off the public network.

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

Check that the server is healthy, and that neither Traefik setup publishes a host port for the app. Open the public HTTPS
URL, complete setup, play a song, seek in it and check live updates in another tab. The direct HTTP health check only tests
the app itself. See [the security decisions](docs/architecture.md#on-the-internet) for the protections built into the app.

- Give accounts only to people you trust. Every user can edit shared songs and consume storage. Monitor free space and
  set a filesystem quota if needed. The free-space checks leave headroom for SQLite but cannot reserve space atomically.
- A public party opens a page without a login (`/party/…`) for everybody who has its link, until the host closes it: guests can search the
  shared library and add songs, but not listen.
- Use a password that you use nowhere else, above all for the admin.
- Restrict access to logs, `.env`, the certificate volume and `data/`, including cookies and database backups. Keep an
  encrypted off-host copy and test restoring it. The daily database snapshot excludes audio.
- Update regularly (below), including the operating system and Docker.

### With Tailscale

Only devices in your tailnet reach the server.

```sh
docker compose up -d --build
sudo tailscale serve --bg 8000   # https://<host>.<tailnet>.ts.net
```

### Images and updates

Multi-arch image build (linux/amd64 and linux/arm64):

```sh
docker buildx build --platform linux/amd64,linux/arm64 -f docker/Dockerfile \
  -t <registry>/homejam:latest --push .
```

Update to a newer version:

```sh
git pull && docker compose pull --ignore-buildable && docker compose build --pull && docker compose up -d
```

The container uses the yt-dlp and solver versions in `backend/uv.lock`. Updates require a new image. If a provider changes,
update to a revision with a refreshed lockfile. To prepare that revision, review the release, adjust `exclude-newer` in
`backend/pyproject.toml` if needed, run `uv lock --upgrade-package yt-dlp --upgrade-package yt-dlp-ejs` in `backend/`,
review the lockfile changes and run `scripts/check.sh backend` from the repository root before rebuilding.

After upgrading from the old HTTPS cookies, sign in again in browsers, the desktop app and Android. Party guests need to
rejoin. Browser and native logins expire after at most 90 days. Keep the existing session secret to preserve API tokens.

From a version that was still called betterspotify: the service in the Compose file has a new name, so rename it in your own Compose files
as well and add `--remove-orphans` to the first `docker compose up`, otherwise the old container keeps the port. The server renames its
database and backups by itself at the first start; going back to the old version means renaming `data/homejam.db` back.
The Android and iOS apps have new ids: install them anew, log in and delete the old ones.

### Backups

The server writes a snapshot of its database to `data/backups/` every day and keeps the 7 newest. They do not help when the disk
breaks, and they leave out the music. `scripts/backup.sh` copies everything to another computer with [restic](https://restic.net),
encrypted and with older versions: it writes a fresh snapshot (`docker compose exec homejam python -m homejam.backup`, the file is
`data/backups/latest.db`), then it backs up the data folder, `.env` and the Compose files. The music plays on meanwhile.

1. Install restic, and write a long random password to a file only root can read. **Keep a copy of it somewhere else:** without the
   password nobody can read the backup.
2. Create `/etc/homejam-backup.env` (`chmod 600`). For a [rest-server](https://github.com/restic/rest-server) in the home network:

   ```dotenv
   RESTIC_REPOSITORY=rest:http://backup-host:8020/homejam/
   RESTIC_REST_USERNAME=homejam
   RESTIC_REST_PASSWORD=...
   RESTIC_PASSWORD_FILE=/etc/homejam-backup.pass
   HOMEJAM_DATA=/opt/homejam/data
   ```

   With `--append-only` on the rest-server somebody who takes over this server cannot delete the backups. Old versions are then
   deleted on the other computer, with `restic forget --prune`.
3. Create the repository once and let the timer run every night. The units assume the folder `/opt/homejam`; adapt the paths.

   ```sh
   sudo sh -c 'set -a; . /etc/homejam-backup.env; restic init'
   sudo cp docker/systemd/homejam-backup.* /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl start homejam-backup.service          # the first backup, now
   sudo systemctl enable --now homejam-backup.timer
   ```

**Restore,** also to try it out: `restic restore latest --target /restore` brings back the folders with their full paths. Put the data
folder and `.env` in their places, copy `backups/latest.db` to `homejam.db` (there must be no `homejam.db-wal` or `homejam.db-shm`
from before), let everything belong to 1000:1000 and start the server. Two servers must not run with the same speakers at once, so
start a trial without the network.

### Moving to another server

1. Prepare the new server up to `docker compose build`, with the same version, and copy `.env`: `SESSION_SECRET` keeps the tokens of
   bridges and analyzers valid. Only change `PUBLIC_URL` and the proxy.
2. Copy the data folder with `rsync -a` while the old server still runs. That takes the longest and changes nothing.
3. Stop the old server (`docker compose stop homejam`), run `rsync -a --delete` once more and start the new one. Stopped first, the
   database is complete; a copy of a running one can be damaged.
4. Set `SERVER_URL` of the bridge and the analyzer to the new address. In the apps it is changed under Settings → Account. A new
   address means that everybody logs in again.
5. Keep the old data until the new server has a backup that you have restored once.

### Configuration

Environment variables of the server, in `.env`:

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | required in Compose | Public HTTPS origin without a path. Local Python development defaults to `http://localhost:8000` |
| `TRUSTED_PROXIES` | loopback in Python, private networks in base Compose | IPs or CIDRs allowed to supply the client IP and scheme. Prefer a single IP. Bundled Traefik sets it automatically |
| `TRAEFIK_NETWORK_PREFIX` | `172.30.250` | Bundled Traefik only, first three octets of the Docker subnet |
| `PROXY_NETWORK` | unset | Name of the existing Docker network for `compose.proxy.yaml` |
| `SESSION_SECRET` | dev value | Key for the hashes of logins and tokens. With an https `PUBLIC_URL` the app refuses to start with less than 32 characters. A new value logs everybody out and makes all tokens invalid |
| `DATA_DIR` | `./data` (image: `/data`) | Database, audio, covers, backups |
| `MAX_PARALLEL_DOWNLOADS` | `2` | Downloads at the same time |
| `MAX_PARALLEL_UPLOADS` | `2` | Own music files converted at the same time, besides the downloads |
| `IMPORT_USER_ID` | unset | Numeric account id that owns the automatic imports. Required with `IMPORT_FOLDER` |
| `IMPORT_FOLDER` | unset | Absolute music directory outside the data directory. With Compose, the host path for `compose.music.yaml` |
| `IMPORT_PRIVATE` | `true` | Add automatic imports privately. Set to `false` for shared imports |
| `IMPORT_SCAN_SECONDS` | `60` | Delay after a scan until the next one, minimum 5 seconds |
| `MIN_FREE_SPACE_MB` | `512` | Free space in MiB to leave when accepting audio, models and downloads |
| `YTDLP_UPDATES` | `false` | Only for a writable installation outside Docker with uv and a supervisor. Enables daily and admin-triggered in-place upgrades |
| `DOWNLOAD_PAUSE_S` | `7` | Minimum seconds between two download starts on average (after a rest three start at once), `0` = no pause. Guards against YouTube's limit. While the server has to use the slower way to YouTube, the pause is half as long again |
| `SEARCH_PAUSE_S` | `3` | Minimum seconds between two searches of a Spotify import, `0` = no pause |
| `SOUND_SEARCH` | `true` | `false` switches off the search by a description of the sound. It needs up to 2 GB of memory while somebody uses it, too much for a Raspberry Pi with 2 GB. "Sounds similar" works without it |
| `SPOTIFY_PLAYLIST_QUERY_HASH`, `SPOTIFY_ARTIST_QUERY_HASH` | in `config.py` | Query hashes of Spotify's web player. Update them when Spotify imports fail with `spotify_unavailable` |
| `FRONTEND_DIST` | unset (image: `/app/frontend`) | Built web app to serve |
| `LOG_LEVEL` | `INFO` | |

### Original audio and quality upgrades

Open **Downloads → Audio quality** in the web or desktop app. The list shows the source format measured at import,
with the songs you have listened to longest first. Expand a song for more detail and the AAC stream format. An unknown
original means Homejam has no measurements for it. A lossless format describes the file and cannot establish how it was
mastered. Re-encoding a low-quality source cannot recover missing detail.

1. Add your files under **Downloads → Own music** or configure an automatic input below. Existing files are left in place.
2. Compare possible replacements under **Audio quality**. Homejam uses MusicBrainz recording IDs when available and
   otherwise compares artist, title and duration. Check the edition before confirming. You can also restore a missing
   original by supplying the exact file of an older uncut upload, even if the song was renamed.
3. Replacing the audio keeps the track id, likes, playlists and history. It removes the previous audio and any cut once
   the new audio is ready. A private import offers to keep a separate copy of a shared song. Skipping a proposal discards
   only the staged copy.

**Find recording** sends the ISRC to [MusicBrainz](https://musicbrainz.org/doc/MusicBrainz_API), or the title and artist when
there is no ISRC or MusicBrainz does not know it.
Check the results and link the appropriate recording. You can remove a link later. The server reads embedded recording IDs
without a network request. Audio stays on the server during identification.

New imports keep the original file, a compatibility AAC copy, and a tag-free FLAC stream for supported lossless sources.
Allow space for all three plus temporary files. With FLAC inputs the original and the stream are typically similar in size.
Web, desktop, Android and iOS prefer FLAC for regular online playback when supported. Downloaded copies take priority.
Offline downloads, party playback and speakers continue to use the compatibility stream. The daily snapshots of the database do not
contain the audio, see [Backups](#backups).

### Audio CDs

The **desktop app for Linux** reads a CD in the drive of its computer: insert it and open **Downloads → Add → Import a CD**. The
server sends the ID of the disc to MusicBrainz and loads the cover from the Cover Art Archive. Check the details, choose the
songs and start. Every finished song is uploaded as FLAC and can be heard while the next one is read. Songs that the library has are
replaced unless they are lossless already; that is decided per song before the start. A song with a read error is left out and can be
tried again.

The pacman package installs `cd-paranoia` and `flac`, the AppImage contains them. When the app says that the user may not read the
drive, add them to the group of `/dev/sr0`, usually `optical` or `cdrom`. CDs that begin with data are not supported.

### Automatic folder imports

Automatic imports are off by default. Sign in as the intended owner and open `/api/auth/me` on the same host to find the
numeric `id`. Set `IMPORT_USER_ID` to that value. New songs are private by default. A possible replacement goes to
**Downloads → Audio quality** for review. The owner's quality page also shows the last scan.

Set `IMPORT_FOLDER` to a dedicated, readable directory on the server, outside `DATA_DIR`. Homejam checks
subdirectories, ignores hidden entries and symlinks, and copies stable files up to 1 GiB. Finish large transfers under a
temporary extension, then rename them into place. Removing a file from this folder leaves the library intact. Unchanged
files stay skipped across restarts, including after a deletion or a skipped proposal. Touch a file to scan it again.
Files without readable audio are named in the server log and skipped until they change.

For **Docker Compose**, append `:compose.music.yaml` to the current `COMPOSE_FILE` in `.env`. It mounts `IMPORT_FOLDER` read-only.
An example with the bundled Traefik proxy follows. Replace the owner, folder and proxy with your installation's values.

```dotenv
COMPOSE_FILE=compose.yaml:compose.traefik.yaml:compose.music.yaml
IMPORT_USER_ID=1
IMPORT_FOLDER=/srv/music
IMPORT_PRIVATE=true
```

Run `docker compose up -d --build homejam` after changes. For a native installation, restart the server.

### Desktop app (Linux and Windows)

An own window with tray, media keys and autostart. It loads the web app from the server, so update the server first.

**Arch Linux:** the releases on GitHub are a pacman repository. Trust its key once:

```sh
curl -fLO https://github.com/mr-shortman/homejam/releases/latest/download/homejam.asc
sudo pacman-key --add homejam.asc
sudo pacman-key --lsign-key FDCF8880D79252300C90E5B1554D607D171A7447
```

Add this to the end of `/etc/pacman.conf`, then run `sudo pacman -Syu homejam`. From then on updates come with those of the system.

```ini
[homejam]
SigLevel = Required
Server = https://github.com/mr-shortman/homejam/releases/latest/download
```

**Other distributions:** download the
[AppImage](https://github.com/mr-shortman/homejam/releases/latest/download/Homejam-x86_64.AppImage), make it executable and start it. It
loads new versions by itself and replaces its file when it quits; "Restart with version …" in the tray menu and Settings → Devices do it
at once. It needs a folder you may write to.

**Windows:** there is no download, build the installer yourself (below) and run a newer one to update. It is not signed, so Windows warns at
its first start: "More info" → "Run anyway". It needs no administrator.

The first start asks for the address of the server (`PUBLIC_URL`) and then for your login. Closing the window keeps the music playing; "Quit" is in
the tray menu, or Ctrl+Q. Autostart is under Settings → Devices. GNOME shows tray icons only with the extension
"AppIndicator and KStatusNotifierItem Support"; without it, start the app again to get the window back.

For development, `pnpm start` runs it from the source. To build it yourself:

```sh
cd desktop && pnpm install
pnpm run package          # AppImage and pacman package in desktop/release/ (needs Docker for the programs that read CDs)
pnpm run package:win      # on Linux too (needs Wine): installer for Windows, Homejam-*.exe
```

To publish a version for Linux, increase `version` in `desktop/package.json`, commit, push and run `scripts/release-desktop.sh` (`--dry-run`
only builds and signs). It needs `gh auth login` and the secret key of `desktop/homejam.asc`. Keep a backup of that key
(`gpg --armor --export-secret-keys "Homejam packages"`): with another one every user has to trust the new one by hand.

### Speakers at home (bridge)

Phones and computers control each other without any setup. To play on Chromecast, Sonos, DLNA, Snapcast or the sound
card of a Raspberry Pi, a small program runs in the home network: the bridge. It connects to the server, never the other way round.

1. Choose a **Linux** computer that is always on, in the same network as the speakers, and install Docker. Docker Desktop
   on macOS or Windows does not work: finding speakers needs the real network of the host (`network_mode: host`).
2. The bridge has to reach the server. With Tailscale that means: install it and join the same tailnet.
3. In the app open Settings → Devices, choose "Add bridge" and copy the token. It is shown only once. The page also shows a
   ready compose file; with the one of this repository instead, put the values into `.env` on the bridge computer:

   ```sh
   SERVER_URL=https://music.example.com   # PUBLIC_URL of the server
   BRIDGE_TOKEN=bb_...
   ```

4. Start it in a clone of this repository:

   ```sh
   docker compose -f compose.bridge.yaml up -d --build
   ```

5. After a few seconds the bridge is online in the settings and lists the speakers it found. Everyone adds the speakers
   they want to their own account there.

**Stereo connected to this computer:** set `LOCAL_OUTPUT=default` (an ALSA device, `aplay -L` lists them) and
`LOCAL_NAME=Stereo`, and uncomment `devices` in `compose.bridge.yaml`.

**Snapcast:** set `SNAPSERVER` to the address of the computer that runs `snapserver`, for example `192.168.178.20`
(`host:port` if the control port is not 1705), or `localhost` when it is the bridge computer. Nothing has to be configured
in `snapserver.conf`. Every connected `snapclient` appears as a speaker; groups are made in Snapweb or the Snapcast app and
play together. Every speaker or group that plays gets its own stream while it is needed, so several people can play
different music at the same time. Afterwards the group returns to the stream it had before. `snapserver` fetches the
audio from the bridge on a random TCP port. If it runs in Docker without `network_mode: host`, use the LAN address
instead of `localhost`. Tested with Snapcast 0.31.

Snapcast plays everything one second late by default. For a quicker response set `buffer = 150` in the section `[stream]`
of `/etc/snapserver.conf`, restart `snapserver`, and set `SNAPSERVER_BUFFER=150` for the bridge. 150 ms are enough when
`snapclient` runs on the same computer; speakers connected over Wi-Fi need more, about 300 to 500 ms, otherwise the music
drops out.

**Firewall:** a firewall on the bridge computer (`ufw`, `firewalld`) usually blocks both the search and the audio. Allow
devices of the home network to reach it, for example `sudo ufw allow from 192.168.178.0/24`. No speaker is found: the
answers to the search (UDP, mDNS port 5353 and SSDP) are blocked. A speaker is found but nothing plays: TCP port 8010
(`HTTP_PORT`), from which speakers load the audio, is blocked. With several networks on the host, `LAN_IP` sets the address the speakers use.
`docker compose -f compose.bridge.yaml logs -f` shows what happens; `LOG_LEVEL=DEBUG` shows more.

### Radio

"Go to radio" in the menu of a song plays the song and then music that fits, also songs that are not in the library yet. YouTube Music
suggests them, and the server loads a few in advance. Only the listener sees them, and they are deleted after two days unless they are kept
("Keep", a like or a playlist). At most 500 per user are there at a time, about 2 GB.

The last ten radios stand among the playlists and go on where they were. They can be hidden one by one (right-click or on their page), or all of
them in the settings under "Account".

### Search by sound (analyzer)

With the switch "By sound" the search finds songs by a description, like "driving alone at night in the rain", and the menu of a song has
"Sounds similar". For that a program on a stronger computer listens to every song once: the analyzer. The computer only
has to be on for new songs; searching works without it. Everything stays on your own computers.

| | Processor (`DEVICE=cpu`) | NVIDIA card with 12 GB (`DEVICE=cuda`) |
|---|---|---|
| Finds | genres, instruments, energy | also moods, situations, what the lyrics are about |
| Time per song | about 7 s with 8 threads of a Ryzen 9 9900X | about 10 s on an RTX 3060, of that 1 s until a song is found at all |
| Memory | 6 GB | 8 GB, and 10.3 GB on the card |
| Download at the first start | about 5 GB of models | about 23 GB of models |

1. In the app open Settings → Admin, choose "Add analyzer" and copy the token. It is shown only once. The page also shows a ready
   compose file; with the one of this repository instead, put the values into `.env` on that computer:

   ```sh
   SERVER_URL=https://music.example.com
   ANALYZER_TOKEN=bn_...
   DEVICE=cuda       # optional, also uncomment `deploy` in the compose file
   ```

2. Get the source code there and start it:

   ```sh
   docker compose -f compose.analyzer.yaml up -d --build
   ```

   Or without Docker, with [uv](https://docs.astral.sh/uv/) and ffmpeg; `analyzer/homejam-analyzer.service` is an example for a
   systemd user service:

   ```sh
   cd analyzer && uv sync --extra models --no-dev
   SERVER_URL=… ANALYZER_TOKEN=… DEVICE=cuda .venv/bin/python -m homejam_analyzer
   ```

It can be stopped at any time and goes on where it was. It runs with low priority; `THREADS` (default 4) limits the processor, and
`DESCRIPTIONS=off` leaves out the large model on the graphics card. When another program needs the card, the analyzer waits and tries again every
five minutes. The log shows progress and the time left.

Private songs are analyzed only when their user switches that on under Settings → Account. The model MuQ-MuLan is licensed for
non-commercial use only.

### Android app

A native app with gestures, notification, downloads that go on while it is closed, and all devices and parties. Administration, uploads and
the review of Spotify imports are in the web app. It is not in a store: build the APK as described in
[android/README.md](android/README.md) and copy it to the phone. On the first start it asks for the address of the server,
the same one you open in the browser (`PUBLIC_URL`), and then for your login. With Tailscale the phone has to be in the tailnet.

> Legal note: downloading YouTube content violates YouTube's terms of service and can be relevant under copyright law.
> Run Homejam exclusively for private use in a closed circle, and give accounts only to people you know.
