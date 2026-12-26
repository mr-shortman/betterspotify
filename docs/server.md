# The server in detail

[README.md](../README.md) shows the quick way with `setup.sh`. Here is what it does, how to do it by hand, and everything that can be set.

## setup.sh

`./setup.sh` opens a menu, `./setup.sh help` lists the commands. What it decides is in `.env` next to the Compose files, and running a
command again changes it. Own lines in there stay. The most important one is `COMPOSE_FILE`: it names the parts that run on this computer,
so every plain `docker compose` command works, also without the script.

Every question can be answered beforehand with an environment variable of the same name as in the tables below, and `--yes` takes the
default for the rest. So a server sets itself up:

```sh
ACCESS=caddy PUBLIC_URL=music.example.com HOMEJAM_DATA=/srv/homejam ./setup.sh server --yes
```

`ACCESS` is `local`, `tailscale`, `caddy`, `traefik` (the one that runs already in Docker, or else the bundled one), `proxy` (own proxy in
Docker, with `PROXY_NETWORK` and `TRUSTED_PROXIES`) or `host` (own proxy without Docker). `ADMIN_USER` and `ADMIN_PASSWORD` create the first account. A password in an environment variable can be read
by other programs of the same user, so change it afterwards.

For changes to the Compose files of your own, write them into a file like `compose.mine.yaml` and append it to `COMPOSE_FILE`: an update
replaces the others.

## By hand

Needs Docker Compose 2.24 or newer ([`!reset`](https://docs.docker.com/reference/compose-file/merge/)).

1. Clone the repository, create a private folder for the data and copy the example of the settings:

   ```sh
   git clone https://github.com/mr-shortman/homejam && cd homejam
   sudo install -d -o 1000 -g 1000 -m 700 data
   cp .env.example .env && chmod 600 .env
   openssl rand -hex 32   # paste into SESSION_SECRET
   ```

   The image runs as UID/GID 1000. With user namespace mapping, use the corresponding ids of the host for `data/`.

2. In `.env` set `PUBLIC_URL` to the exact address that users open, such as `https://music.example.com`, and `COMPOSE_FILE` as described
   [below](#on-the-internet). Give the app its own hostname.
3. Start it and open the link in the log, `setup_link`. It contains the code for the first account, which is the admin, so that nobody else
   can be faster:

   ```sh
   docker compose up -d
   docker compose logs homejam | grep "Setup code"
   ```

Everybody else needs an invite link of an admin.

## With Tailscale

Only devices in your tailnet reach the server. MagicDNS and HTTPS certificates have to be on in the
[settings of the tailnet](https://login.tailscale.com/admin/dns). Set `COMPOSE_FILE=compose.yaml` and
`PUBLIC_URL=https://<host>.<tailnet>.ts.net`.

```sh
docker compose up -d
sudo tailscale serve --bg 8000
```

## On the internet

Point the DNS record of the domain (`A`, and `AAAA` if you have IPv6) to the proxy. Expose only TCP 80 and 443 and, for HTTP/3,
UDP 443. Keep port 8000 private. Only one proxy can bind port 443. If switching from Tailscale Serve, turn it off first
(`sudo tailscale serve --https=443 off`). Choose **one** of the following setups.

### Bundled Caddy

Set `COMPOSE_FILE=compose.yaml:compose.caddy.yaml`. [Caddy](https://caddyserver.com) obtains and renews the certificate.

### Bundled Traefik

Set `COMPOSE_FILE=compose.yaml:compose.traefik.yaml`. Traefik handles certificates and redirects to HTTPS. The app has no
published ports. The two containers use `172.30.250.0/29`, with Traefik at `.2` and the app at `.3`. If this overlaps an
existing network, set `TRAEFIK_NETWORK_PREFIX` to the first three octets of an unused private subnet.

### Existing Traefik in Docker

`./setup.sh server` finds a Traefik that runs in Docker on the ports 80 and 443 or in the network of the host. Choose "With an own domain
and the Traefik that runs here already". It reads the network, the entry point and the certificate resolver from the settings of Traefik,
shows them and connects Homejam with labels (`compose.traefik-labels.yaml`). If Traefik does not read labels (`providers.docker`), the
script shows the route to add to its dynamic configuration. Without a fixed IP of Traefik, all containers in the shared network may name
the address of a visitor: prefer a fixed one when you do not trust them.

By hand, use a dedicated Docker network shared with Traefik. Give Traefik a fixed IP on it. Put the **actual network name and
Traefik IP** in `.env`. For example, on a network named `music-proxy` with the proxy at `172.30.251.2`, use

```dotenv
COMPOSE_FILE=compose.yaml:compose.proxy.yaml
PROXY_NETWORK=music-proxy
TRUSTED_PROXIES=172.30.251.2
```

For a Traefik that reads labels, append `:compose.traefik-labels.yaml` and set `TRAEFIK_HOST`, `TRAEFIK_ENTRYPOINT` and
`TRAEFIK_CERTRESOLVER`, see the comment in that file. Otherwise route the HTTPS host to `http://homejam:8000` in the existing proxy.
Configure TLS, redirects and limits in your proxy. [docker/traefik.yaml](../docker/traefik.yaml) shows the file-provider route,
per-address limits and TLS options. Adapt the hostname, entry point and certificate resolver to your installation.

### A proxy on the host

For a proxy running directly on the host use just `compose.yaml`, forward to `127.0.0.1:8000` and set `TRUSTED_PROXIES` to
the proxy address as seen by the app, usually the Docker bridge gateway.

### Settings of an own proxy

For your own proxy, check the following settings.

- Preserve the public `Host`, set `X-Forwarded-Proto: https` and replace incoming `X-Forwarded-For` with the visitor's address.
  Leave Traefik's `forwardedHeaders.insecure` off. If there is a trusted load balancer in front, configure its exact IPs.
- Pass through range requests and stream `/api/events` and `/api/bridge/events` without buffering. Allow up to 1 GiB per
  audio file and 2 GiB for analyzer models. Traefik's [read timeout](https://doc.traefik.io/traefik/reference/install-configuration/entrypoints/)
  covers the entire request. The bundled configuration allows one hour for HTTPS uploads.
- Keep shared caching off and exclude credentials, query strings, invitation URLs and party links from access logs.
  Keep the Docker socket and the Traefik dashboard off the public network.

### Check it

`docker compose ps` has to show the server as healthy, and with Traefik no port of the app on the host. Open the public address, play a song,
seek in it and check live updates in another tab. The health check only tests the app itself. The protections built into the app are in
[architecture.md](architecture.md#on-the-internet).

- Give accounts only to people you trust. Every user can edit shared songs and consume storage. Monitor free space and
  set a filesystem quota if needed. The free-space checks leave headroom for SQLite but cannot reserve space atomically.
- A public party opens a page without a login (`/party/…`) for everybody who has its link, until the host closes it: guests can search the
  shared library and add songs, but not listen.
- Use a password that you use nowhere else, above all for the admin.
- Restrict access to logs, `.env`, the certificate volume and `data/`, including cookies and database backups. Keep an
  encrypted off-host copy and test restoring it. The daily database snapshot excludes audio.
- Update regularly (below), including the operating system and Docker.

## Updates

`./setup.sh update` loads the new Compose files and images and restarts what has changed. By hand:

```sh
git pull && docker compose pull && docker compose up -d
```

The images are renewed when there is a new version of Homejam, and also when yt-dlp has one, because YouTube changes often. If downloads
suddenly fail, an update is the first thing to try. To go back, set `HOMEJAM_VERSION` to an older tag from
[the list](https://github.com/mr-shortman/homejam/pkgs/container/homejam) and restore the database from before: an older version cannot
read a newer one.

After upgrading from the old HTTPS cookies, sign in again in browsers, the desktop app and Android. Party guests need to
rejoin. Browser and native logins expire after at most 90 days. Keep the existing session secret to preserve API tokens.

From a version that was still called betterspotify: the service in the Compose file has a new name, so rename it in your own Compose files
as well and add `--remove-orphans` to the first `docker compose up`, otherwise the old container keeps the port. The server renames its
database and backups by itself at the first start; going back to the old version means renaming `data/homejam.db` back.
The Android and iOS apps have new ids: install them anew, log in and delete the old ones.

## Backups

**Once, into one file:** `./setup.sh backup now` writes the settings, a fresh snapshot of the database and all music into a `.tar`, while the
music plays on. `./setup.sh restore FILE` brings it back, also on a new computer: put `setup.sh` there and run it. The data that is there
before is only renamed.

**Every night, encrypted:**

The server writes a snapshot of its database to `data/backups/` every day and keeps the 7 newest. They do not help when the disk
breaks, and they leave out the music. `scripts/backup.sh` copies everything to another computer with [restic](https://restic.net),
encrypted and with older versions: it writes a fresh snapshot (`docker compose exec homejam python -m homejam.backup`, the file is
`data/backups/latest.db`), then it backs up the data folder, `.env` and the Compose files. The music plays on meanwhile.

`./setup.sh backup nightly` does the following three steps.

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

## Moving to another server

The short way for a small library is `backup now` and `restore`. With much music:

1. Prepare the new server up to `docker compose pull`, with the same version, and copy `.env`: `SESSION_SECRET` keeps the tokens of
   bridges and analyzers valid. Only change `PUBLIC_URL` and the proxy.
2. Copy the data folder with `rsync -a` while the old server still runs. That takes the longest and changes nothing.
3. Stop the old server (`docker compose stop homejam`), run `rsync -a --delete` once more and start the new one. Stopped first, the
   database is complete; a copy of a running one can be damaged.
4. Set `SERVER_URL` of the bridge and the analyzer to the new address. In the apps it is changed under Settings → Account. A new
   address means that everybody logs in again.
5. Keep the old data until the new server has a backup that you have restored once.

## Configuration

Environment variables of the server, in `.env`:

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | required in Compose | Public HTTPS origin without a path. Only `http://localhost` works without HTTPS, to try it out |
| `TRUSTED_PROXIES` | loopback in Python, private networks in base Compose | IPs or CIDRs allowed to supply the client IP and scheme. Prefer a single IP. Bundled Traefik sets it automatically |
| `TRAEFIK_NETWORK_PREFIX` | `172.30.250` | Bundled Traefik only, first three octets of the Docker subnet |
| `PROXY_NETWORK` | unset | Name of the existing Docker network for `compose.proxy.yaml` |
| `TRAEFIK_HOST` | unset | For `compose.traefik-labels.yaml`: the host of `PUBLIC_URL`. `setup.sh` sets it |
| `TRAEFIK_ENTRYPOINT` | `websecure` | For `compose.traefik-labels.yaml`: name of the HTTPS entry point of the existing Traefik |
| `TRAEFIK_CERTRESOLVER` | unset | For `compose.traefik-labels.yaml`: its certificate resolver, empty if it has the certificate already |
| `SESSION_SECRET` | dev value | Key for the hashes of logins and tokens. With an https `PUBLIC_URL` the app refuses to start with less than 32 characters. A new value logs everybody out and makes all tokens invalid |
| `HOMEJAM_DATA` | `./data` | Compose: folder on the host for database, audio, covers and backups. A relative path begins with `./` |
| `HOMEJAM_PORT` | `8000` | Compose: port on `127.0.0.1` for Tailscale or a proxy on the host |
| `HOMEJAM_VERSION` | `latest` | Compose: tag of the images. `local` with images built here |
| `DATA_DIR` | `./data` (image: `/data`) | The same folder as the server sees it. Leave it alone with Docker |
| `MAX_PARALLEL_DOWNLOADS` | `2` | Downloads at the same time |
| `MAX_PARALLEL_UPLOADS` | `2` | Own music files converted at the same time, besides the downloads |
| `IMPORT_USER` | unset | Name of the account that owns the automatic imports. Required with `IMPORT_FOLDER` |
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

The variables of the bridge are in [speakers.md](speakers.md), those of the analyzer in [sound-search.md](sound-search.md).

## Original audio and quality upgrades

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

## Audio CDs

The **desktop app for Linux** reads a CD in the drive of its computer: insert it and open **Downloads → Add → Import a CD**. The
server sends the ID of the disc to MusicBrainz and loads the cover from the Cover Art Archive. Check the details, choose the
songs and start. Every finished song is uploaded as FLAC and can be heard while the next one is read. Songs that the library has are
replaced unless they are lossless already; that is decided per song before the start. A song with a read error is left out and can be
tried again.

The pacman package installs `cd-paranoia` and `flac`, the AppImage contains them. When the app says that the user may not read the
drive, add them to the group of `/dev/sr0`, usually `optical` or `cdrom`. CDs that begin with data are not supported.

## Automatic folder imports

Automatic imports are off by default. `./setup.sh server` asks for them under "More settings". By hand, `IMPORT_USER` is the name of the
account that owns the songs. New songs are private by default. A possible replacement goes to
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
IMPORT_USER=anna
IMPORT_FOLDER=/srv/music
IMPORT_PRIVATE=true
```

Run `docker compose up -d` after changes. For a native installation, restart the server.
