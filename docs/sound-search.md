# Search by sound (analyzer)

With the switch "By sound" the search finds songs by a description, like "driving alone at night in the rain", and the menu of a song has
"Sounds similar". For that a program on a stronger computer listens to every song once: the analyzer. The computer only
has to be on for new songs; searching works without it. Everything stays on your own computers.

| | Processor (`DEVICE=cpu`) | NVIDIA card with 12 GB (`DEVICE=cuda`) |
|---|---|---|
| Finds | genres, instruments, energy | also moods, situations, what the lyrics are about |
| Time per song | about 7 s with 8 threads of a Ryzen 9 9900X | about 10 s on an RTX 3060, of that 1 s until a song is found at all |
| Memory | 6 GB | 8 GB, and 10.3 GB on the card |
| Download at the first start | about 5 GB of models | about 23 GB of models |

```sh
curl -fsSLO https://raw.githubusercontent.com/mr-shortman/homejam/main/setup.sh
bash setup.sh analyzer
```

The script asks for the address of the server and the login of the admin, finds out whether the graphics card can be used, and starts
the analyzer. The image has 10 GB. For the graphics card install the
[NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) first.

It can be stopped at any time and goes on where it was. It runs with low priority; `THREADS` (default 4) limits the processor, and
`DESCRIPTIONS=off` leaves out the large model on the graphics card. When another program needs the card, the analyzer waits and tries again every
five minutes. The log shows progress and the time left.

Private songs are analyzed only when their user switches that on under Settings → Account. The model MuQ-MuLan is licensed for
non-commercial use only.

## By hand

In the app open Settings → Admin and choose "Add analyzer". The page shows a token and a finished compose file, both only once. Save it on
that computer as `compose.analyzer.yaml` and run `docker compose -f compose.analyzer.yaml up -d`.

With the files of this repository, put this into `.env` and run `docker compose up -d`:

```dotenv
COMPOSE_FILE=compose.analyzer.yaml:compose.analyzer-gpu.yaml   # without the second one for DEVICE=cpu
SERVER_URL=https://music.example.com
ANALYZER_TOKEN=bn_...
DEVICE=cuda
```

Or without Docker, in a clone with [uv](https://docs.astral.sh/uv/) and ffmpeg; `analyzer/homejam-analyzer.service` is an example for a
systemd user service:

```sh
cd analyzer && uv sync --extra models --no-dev
SERVER_URL=… ANALYZER_TOKEN=… DEVICE=cuda .venv/bin/python -m homejam_analyzer
```
