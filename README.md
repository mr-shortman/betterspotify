<img src="assets/icon.svg" width="64" height="64" alt="">

# betterspotify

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
cd backend && PUBLIC_URL=http://localhost:5173 DATA_DIR=./data uv run python -m betterspotify   # API on :8000
cd frontend && pnpm dev                                                                          # UI on :5173
```

`PUBLIC_URL` must be the URL the browser uses (here the Vite dev server, which proxies `/api` to :8000), otherwise the
Origin check refuses requests.

Checks (must be green before a change is done):

```sh
scripts/check.sh            # backend and bridge: ruff format check, ruff, mypy, pytest · frontend: tsc, vitest, build · desktop: tsc, vitest · android: unit tests, lint, build (only with an Android SDK)
scripts/check.sh backend    # or only one part: backend, frontend, bridge, desktop, android
```

## Repository layout

| Path | Content |
|---|---|
| `backend/` | FastAPI app (`src/betterspotify`), Alembic migrations, pytest tests |
| `frontend/` | React + Vite SPA, PWA |
| `desktop/` | Desktop app for Linux and Windows: Electron around the web app |
| `ios/` | Native iOS app (SwiftUI), built on GitHub, installed with SideStore ([docs/ios-app.md](docs/ios-app.md)) |
| `bridge/` | Program for the home network that plays on speakers (own Python package and image) |
| `android/` | Android app: the web app with a native player and downloads ([android/README.md](android/README.md)) |
| `docs/` | Architecture with its decisions, design system |
| `tasks/` | Workflow for small local models: task files and scripts ([tasks/README.md](tasks/README.md)) |
| `scripts/check.sh` | All checks |
| `scripts/icons.sh` | Renders the PNG icons from `assets/icon.svg` |
| `.pi/` | pi commands of that workflow, and extra rules that only small models get |

## Deployment

Requirements: Docker (with Compose) and a way to reach the server with HTTPS: Tailscale, as described here, or a
[reverse proxy](#without-tailscale).

1. Copy the example environment file and set `PUBLIC_URL` to the URL you will open and a random `SESSION_SECRET`:

   ```sh
   cp .env.example .env
   openssl rand -hex 32   # paste into SESSION_SECRET
   ```

2. Build and start the container:

   ```sh
   docker compose up -d --build
   ```

3. Expose the app on your tailnet with HTTPS:

   ```sh
   sudo tailscale serve --bg 8000
   ```

4. Open `https://<host>.<tailnet>.ts.net`. The first account you create in the setup flow is the admin.

Multi-arch image build (linux/amd64 and linux/arm64):

```sh
docker buildx build --platform linux/amd64,linux/arm64 -f docker/Dockerfile \
  -t <registry>/betterspotify:latest --push .
```

Update to a newer version:

```sh
git pull && docker compose up -d --build
```

### Without Tailscale

The container listens on `127.0.0.1:8000`. Put a reverse proxy with HTTPS in front of it and set `PUBLIC_URL` to its address.
The proxy has to pass on `X-Forwarded-For` and `X-Forwarded-Proto` and must not buffer `/api/events` (server-sent events).

- **Create the first account before the server is reachable.** On an empty database whoever comes first becomes the admin.
- The limits for logins and party guests count per address. When the proxy is not in a private network, name it in `TRUSTED_PROXIES`;
  otherwise all visitors look like one.
- Only invited people get an account. The one page without a login is the guest page of a party (`/party/…`), while a host has
  opened it: guests can search the shared library and add songs, but not listen.

### Configuration

Environment variables of the server, in `.env`:

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:8000` | URL users open; used for the Origin check, `https://` turns on Secure cookies |
| `TRUSTED_PROXIES` | private networks | Addresses of the reverse proxy, comma-separated, networks as `10.0.0.0/8`. Only their `X-Forwarded-For` is believed |
| `SESSION_SECRET` | dev value | Key for the hashes of logins and tokens. With an https `PUBLIC_URL` the app refuses to start with the dev value |
| `DATA_DIR` | `./data` (image: `/data`) | Database, audio, covers, backups |
| `MAX_PARALLEL_DOWNLOADS` | `2` | Downloads at the same time |
| `MAX_PARALLEL_UPLOADS` | `2` | Own music files converted at the same time, besides the downloads |
| `DOWNLOAD_PAUSE_S` | `10` | Minimum seconds between two download starts, `0` = no pause. Guards against YouTube's limit |
| `SEARCH_PAUSE_S` | `3` | Minimum seconds between two searches of a Spotify import, `0` = no pause |
| `SPOTIFY_PLAYLIST_QUERY_HASH`, `SPOTIFY_ARTIST_QUERY_HASH` | in `config.py` | Query hashes of Spotify's web player. Update them when Spotify imports fail with `spotify_unavailable` |
| `FRONTEND_DIST` | unset (image: `/app/frontend`) | Built web app to serve |
| `LOG_LEVEL` | `INFO` | |

Storage: about 1 MB per minute of music, 1,000 tracks are about 4 GB.

### Desktop app (Linux and Windows)

An own window with tray, media keys and autostart. It loads the web app from the server, so update the server first.

```sh
cd desktop && pnpm install && pnpm run package    # AppImage and pacman package in desktop/release/
sudo pacman -U release/betterspotify-*.pacman     # Arch; elsewhere make the AppImage executable and start it
pnpm run package:win                              # on Linux too (needs Wine): installer for Windows, betterspotify-*.exe
```

The Windows installer is not signed, so Windows warns at its first start: "More info" → "Run anyway". It needs no administrator.
To update, run a newer installer.

The first start asks for the address of the server (`PUBLIC_URL`). Closing the window keeps the music playing; "Quit" is in
the tray menu, or Ctrl+Q. Autostart is under Settings → Devices. GNOME shows tray icons only with the extension
"AppIndicator and KStatusNotifierItem Support"; without it, start the app again to get the window back.

For development, `pnpm start` runs it from the source.

### Speakers at home (bridge)

Phones and computers control each other without any setup. To play on Chromecast, Sonos, DLNA, Snapcast or the sound
card of a Raspberry Pi, a small program runs in the home network: the bridge. It connects to the server, never the other way round.

1. Choose a **Linux** computer that is always on, in the same network as the speakers, and install Docker. Docker Desktop
   on macOS or Windows does not work: finding speakers needs the real network of the host (`network_mode: host`).
2. The bridge has to reach the server. With the deployment above that means: install Tailscale and join the same tailnet.
3. In the app open Settings → Devices, choose "Add bridge" and copy the token. It is shown only once. The page also shows a
   ready compose file; with the one of this repository instead, put the values into `.env` on the bridge computer:

   ```sh
   SERVER_URL=https://<host>.<tailnet>.ts.net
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

### Android app

The app shows the web app of your server and plays with Android's own player, so music, notification and downloads also work
while it is in the background or closed. It is not in a store: build the APK as described in
[android/README.md](android/README.md) and copy it to the phone. On the first start it asks for the address of the server,
the same one you open in the browser (`PUBLIC_URL`). With Tailscale the phone has to be in the tailnet.

Database backups are written daily to `data/backups/` (the 7 newest are kept); audio files are not backed up.
Downloads can be loaded again, but keep your own copy of music files that you uploaded: the server only stores them as AAC.

> Legal note: downloading YouTube content violates YouTube's terms of service and can be relevant under copyright law.
> Run betterspotify exclusively for private use in a closed circle, and give accounts only to people you know.
