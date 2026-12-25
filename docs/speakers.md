# Speakers at home (bridge)

Phones and computers control each other without any setup. To play on Chromecast, Sonos, DLNA, Snapcast or the sound
card of a Raspberry Pi, a small program runs in the home network: the bridge. It connects to the server, never the other way round.

It needs a **Linux** computer that is always on, in the same network as the speakers, with Docker. Docker Desktop on macOS or Windows does
not work: finding speakers needs the real network of the host (`network_mode: host`). It can be the computer of the server.

```sh
curl -fsSLO https://raw.githubusercontent.com/mr-shortman/homejam/main/setup.sh
bash setup.sh bridge
```

The script asks for the address of the server and for your login, connects the bridge to your account and starts it. With Tailscale this
computer has to be in the same tailnet. Afterwards everyone adds the speakers they want to their own account under Settings → Devices.
Run it again to change something.

## By hand

In the app open Settings → Devices and choose "Add bridge". The page shows a token and a finished compose file, both only once. Save it on
that computer as `compose.bridge.yaml` and run `docker compose -f compose.bridge.yaml up -d`.

With the files of this repository, put this into `.env` and run `docker compose up -d`:

```dotenv
COMPOSE_FILE=compose.bridge.yaml
SERVER_URL=https://music.example.com
BRIDGE_TOKEN=bb_...
```

On the computer of the server append `:compose.bridge.yaml` to the `COMPOSE_FILE` that is there.

| Variable | Default | Meaning |
|---|---|---|
| `SERVER_URL` | required | `PUBLIC_URL` of the server |
| `BRIDGE_TOKEN` | required | Token from the settings of the app |
| `LOCAL_OUTPUT` | unset | Sound device of this computer, usually `default` (`aplay -L` lists them). Also add `:compose.bridge-sound.yaml` to `COMPOSE_FILE` |
| `LOCAL_NAME` | name of the computer | What this speaker is called |
| `SNAPSERVER` | unset | Address of a Snapcast server |
| `SNAPSERVER_BUFFER` | `1000` | Its `buffer` in milliseconds |
| `HTTP_PORT` | `8010` | Port that speakers load the audio from |
| `LAN_IP` | automatic | Address of this computer for the speakers, when it is in several networks |
| `LOG_LEVEL` | `INFO` | |

## Details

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

On the stereo and on Snapcast songs follow each other without a gap, or overlap when the crossfade is on (Settings →
Playback). Chromecast, Sonos and DLNA speakers load the next song themselves and cannot crossfade.

**Firewall:** a firewall on the bridge computer (`ufw`, `firewalld`) usually blocks both the search and the audio. Allow
devices of the home network to reach it, for example `sudo ufw allow from 192.168.178.0/24`. No speaker is found: the
answers to the search (UDP, mDNS port 5353 and SSDP) are blocked. A speaker is found but nothing plays: TCP port 8010
(`HTTP_PORT`), from which speakers load the audio, is blocked. With several networks on the host, `LAN_IP` sets the address the speakers use.
`./setup.sh logs bridge` shows what happens; `LOG_LEVEL=DEBUG` shows more.
