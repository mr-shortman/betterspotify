<img src="assets/icon.svg" width="64" height="64" alt="">

# betterspotify

Self-hosted Spotify-style music streaming for a household or circle of friends. Paste a YouTube link, the server
downloads the audio once (yt-dlp + ffmpeg, AAC/m4a), and everyone can stream it in the browser or the installable PWA.
What and why: [SPEC.md](SPEC.md). Rules for coding agents: [AGENTS.md](AGENTS.md). Task workflow:
[tasks/README.md](tasks/README.md).

> Private use in a closed circle only. Downloading from YouTube violates YouTube's terms of service (SPEC §8).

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

Checks (must be green before a task is done):

```sh
scripts/check.sh            # backend: ruff format check, ruff, mypy, pytest · frontend: tsc, vitest, build
scripts/check.sh backend    # or only one side
```

## Repository layout

| Path | Content |
|---|---|
| `backend/` | FastAPI app (`src/betterspotify`), Alembic migrations, pytest tests |
| `frontend/` | React + Vite SPA, PWA |
| `tasks/` | Task files and the Qwen/DeepSeek workflow scripts |
| `scripts/check.sh` | All checks |
| `.pi/prompts/` | pi commands `/implement`, `/rework` (Qwen) and `/task`, `/review` (DeepSeek) |

## Agent workflow in short

1. One-time: `git remote add origin <url>`, push `main` and `develop`, log pi into DeepSeek
   (`export DEEPSEEK_API_KEY=…` or `pi auth login`), start the local Qwen server.
2. `tasks/status.sh` shows what is ready. `tasks/run.sh 5` lets Qwen implement and DeepSeek review the next five tasks,
   or run the steps by hand (`/implement` in pi with Qwen, `tasks/review.sh NNN`).
3. New work: start `pi --model deepseek/deepseek-v4-pro --thinking high` and use `/task <wish>`.

pi loads the project commands from `.pi/prompts/` only after you trust the project once (pi asks on the first start; the
scripts pass `--approve`).

## Deployment

Docker image, compose file and Tailscale setup: added by task 022 (see `tasks/022-*.md`).
