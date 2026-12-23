<img src="assets/icon.svg" width="64" height="64" alt="">

# Homejam

Self-hosted Spotify-style music streaming for a household or circle of friends. Search YouTube Music and download songs,
albums or whole artists, paste a YouTube link, or upload your own music files: the server downloads the audio once (yt-dlp + ffmpeg, AAC/m4a), and everyone (or only you, for private songs) can stream it in the browser, the installable PWA, the desktop app or the Android app.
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
| `ios/` | Native iOS app (SwiftUI), built on GitHub, installed with SideStore ([docs/ios-app.md](docs/ios-app.md)) |
| `bridge/` | Program for the home network that plays on speakers (own Python package and image) |
| `analyzer/` | Program for a stronger computer that listens to the songs, for the search by sound (own Python package and image) |
| `android/` | Android app: the web app with a native player and downloads ([android/README.md](android/README.md)) |
| `docs/` | Architecture with its decisions, design system |
| `tasks/` | Workflow for small local models: task files and scripts ([tasks/README.md](tasks/README.md)) |
| `scripts/check.sh` | All checks |
| `scripts/icons.sh` | Renders the PNG icons from `assets/icon.svg` |
| `scripts/tick.sh` | Makes the sound for matching the speakers of a party |
| `.pi/` | pi commands of that workflow, and extra rules that only small models get |

## Deployment

Requirements: Docker (with Compose) and a way to reach the server with HTTPS: a domain ([on the internet](#on-the-internet)) or
[Tailscale](#with-tailscale).

1. Copy the example environment file and set `PUBLIC_URL` to the URL you will open and a random `SESSION_SECRET`:

   ```sh
   cp .env.example .env && chmod 600 .env
   openssl rand -hex 32   # paste into SESSION_SECRET
   ```

2. Start it as described in one of the next two sections.
3. Open `PUBLIC_URL` and create the first account, which is the admin. The page asks for the setup code from the log, so that nobody
   else can be faster:

   ```sh
   docker compose logs homejam | grep "Setup code"
   ```

Everybody else needs an invite link of an admin.

### On the internet

1. Point the DNS record of the domain (`A`, and `AAAA` if you have IPv6) to the server. At home, also forward the TCP ports 80 and
   443 and the UDP port 443 of the router to it, and no others.
2. Start the server together with [Caddy](https://caddyserver.com), which gets the certificate for `PUBLIC_URL` and renews it:

   ```sh
   docker compose -f compose.yaml -f compose.caddy.yaml up -d --build
   ```

   With `COMPOSE_FILE=compose.yaml:compose.caddy.yaml` in `.env`, plain `docker compose` commands use both files.

If you prefer [Traefik](https://traefik.io), use `compose.traefik.yaml` instead of `compose.caddy.yaml`; it does the same. Only one
program can have port 443: if the server was reachable with `tailscale serve` before, turn that off first
(`sudo tailscale serve --https=443 off`).

A reverse proxy that you already have works as well, without either file. It has to

- forward to `127.0.0.1:8000`. Never publish port 8000 itself: it speaks HTTP without encryption;
- send `X-Forwarded-For` with the address of the visitor, otherwise all of them share the limits for logins and party guests. When the proxy is not in a
  private network, name it in `TRUSTED_PROXIES`;
- not buffer `/api/events` and `/api/bridge/events` (server-sent events), and allow request bodies up to 1 GB for own music files,
  also when they take long. Traefik stops after 60 seconds unless `respondingTimeouts.readTimeout` of the entry point is higher.

What protects the server is described in [docs/architecture.md](docs/architecture.md#on-the-internet). What remains up to you:

- Give accounts only to people you trust. Every user can edit the shared songs and fill the disk.
- A public party opens a page without a login (`/party/…`) for everybody who has its link, until the host closes it: guests can search the
  shared library and add songs, but not listen.
- Use a password that you use nowhere else, above all for the admin.
- Update regularly (below), also the operating system and Docker, and keep a copy of `data/` on another disk.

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

From a version that was still called betterspotify: the service in the Compose file has a new name, so rename it in your own Compose files
as well and add `--remove-orphans` to the first `docker compose up`, otherwise the old container keeps the port. The server renames its
database and backups by itself at the first start; going back to the old version means renaming `data/homejam.db` back.
The Android and iOS apps have new ids: install them anew, log in and delete the old ones.

### Configuration

Environment variables of the server, in `.env`:

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:8000` | URL users open; used for the Origin check, `https://` turns on Secure cookies |
| `TRUSTED_PROXIES` | private networks | Addresses of the reverse proxy, comma-separated, networks as `10.0.0.0/8`. Only their `X-Forwarded-For` is believed |
| `SESSION_SECRET` | dev value | Key for the hashes of logins and tokens. With an https `PUBLIC_URL` the app refuses to start with less than 32 characters. A new value logs everybody out and makes all tokens invalid |
| `DATA_DIR` | `./data` (image: `/data`) | Database, audio, covers, backups |
| `MAX_PARALLEL_DOWNLOADS` | `2` | Downloads at the same time |
| `MAX_PARALLEL_UPLOADS` | `2` | Own music files converted at the same time, besides the downloads |
| `DOWNLOAD_PAUSE_S` | `10` | Minimum seconds between two download starts, `0` = no pause. Guards against YouTube's limit |
| `SEARCH_PAUSE_S` | `3` | Minimum seconds between two searches of a Spotify import, `0` = no pause |
| `SOUND_SEARCH` | `true` | `false` switches off the search by a description of the sound. It needs up to 2 GB of memory while somebody uses it, too much for a Raspberry Pi with 2 GB. "Sounds similar" works without it |
| `SPOTIFY_PLAYLIST_QUERY_HASH`, `SPOTIFY_ARTIST_QUERY_HASH` | in `config.py` | Query hashes of Spotify's web player. Update them when Spotify imports fail with `spotify_unavailable` |
| `FRONTEND_DIST` | unset (image: `/app/frontend`) | Built web app to serve |
| `LOG_LEVEL` | `INFO` | |

Storage: about 1 MB per minute of music, 1,000 tracks are about 4 GB.

### Desktop app (Linux and Windows)

An own window with tray, media keys and autostart. It loads the web app from the server, so update the server first.

```sh
cd desktop && pnpm install && pnpm run package    # AppImage and pacman package in desktop/release/
sudo pacman -U release/Homejam-*.pacman     # Arch; elsewhere make the AppImage executable and start it
pnpm run package:win                              # on Linux too (needs Wine): installer for Windows, Homejam-*.exe
```

The Windows installer is not signed, so Windows warns at its first start: "More info" → "Run anyway". It needs no administrator.
To update, run a newer installer.

The first start asks for the address of the server (`PUBLIC_URL`) and then for your login. Closing the window keeps the music playing; "Quit" is in
the tray menu, or Ctrl+Q. Autostart is under Settings → Devices. GNOME shows tray icons only with the extension
"AppIndicator and KStatusNotifierItem Support"; without it, start the app again to get the window back.

For development, `pnpm start` runs it from the source.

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

The app shows the web app of your server and plays with Android's own player, so music, notification and downloads also work
while it is in the background or closed. It is not in a store: build the APK as described in
[android/README.md](android/README.md) and copy it to the phone. On the first start it asks for the address of the server,
the same one you open in the browser (`PUBLIC_URL`), and then for your login. With Tailscale the phone has to be in the tailnet.

Database backups are written daily to `data/backups/` (the 7 newest are kept); audio files are not backed up.
Downloads can be loaded again, but keep your own copy of music files that you uploaded: the server only stores them as AAC.

> Legal note: downloading YouTube content violates YouTube's terms of service and can be relevant under copyright law.
> Run Homejam exclusively for private use in a closed circle, and give accounts only to people you know.
