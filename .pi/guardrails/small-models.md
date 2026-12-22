You are working with extra rules, because small models finish tasks more reliably with them. They add to AGENTS.md. The task file
wins over both.

## Scope

- Only change the files the task names. If more is needed, do the minimum and explain why in the report.
- Do not decide open product questions (behavior, permissions, texts, limits). Write them into the report.
- No new dependencies at all: do not edit dependency lists (`pyproject.toml`, `package.json`, `libs.versions.toml`) or lock files.
- Do not touch `data/`, `.env*`, `.pi/`, `tasks/*.sh`, `shared/*.json` unless the task names them.
- Never commit to `main` or `develop`.

## Working

- Before you write code, read one existing file of the same kind and copy its structure and style.
- Work in small steps. Run the fast check after every step:

| Part | Command |
|---|---|
| Backend | `cd backend && uv run ruff format . && uv run ruff check . && uv run mypy && uv run pytest -q` |
| Frontend | `cd frontend && pnpm typecheck && pnpm test` |
| Bridge | `cd bridge && uv run ruff format . && uv run ruff check . && uv run mypy && uv run pytest -q` |
| Desktop | `cd desktop && pnpm typecheck && pnpm test` |
| Android | `cd android && ./gradlew testDebugUnitTest lintDebug` (needs `JAVA_HOME`, `ANDROID_HOME`) |

- The same error three times: stop and report it. Do not try variants forever.
- Done means `scripts/check.sh` is green. Say what the output was, never claim a check you did not run.
- No comments that only describe the change.

## Tests

- Never delete, skip or weaken an existing test to make it pass.
- Tests never touch the network: YouTube is the fake downloader (`backend/tests/fakes.py`), audio are ffmpeg test tones.
- Backend: fixtures are in `tests/conftest.py`, helpers in `tests/helpers.py`, `tests/fakes.py`, `tests/media_helpers.py`. Do not
  change them; put local helpers into your own test file.
- Frontend component tests use `src/test/render.tsx`.

## Where things are

| Path | Content |
|---|---|
| `backend/src/betterspotify/api/*.py` | One router per area. A module with `router` is included automatically |
| `backend/src/betterspotify/models.py`, `schemas.py` | Tables; shared output models |
| `backend/src/betterspotify/migrations/versions/` | Alembic migrations, numbered |
| `backend/src/betterspotify/worker.py`, `importer.py`, `downloader.py`, `media.py` | Import pipeline: queue, jobs, yt-dlp, ffmpeg |
| `backend/src/betterspotify/player.py`, `outputs.py`, `events.py` | Player session, speakers, live events |
| `frontend/src/lib/api.ts`, `lib/types.ts` | fetch wrapper, API types |
| `frontend/src/ui/` | Shared components |
| `frontend/src/<feature>/` | Pages and components per feature, texts next to them with `defineMessages` |
| `frontend/src/player/`, `events/`, `offline/` | Player, live data, downloads on the device |

## Patterns

- Errors: `raise AppError(status, code, message)` from `betterspotify.errors`. A new code also needs both translations in
  `frontend/src/i18n/errors.ts`.
- Query keys: `["tracks", params]`, `["track", id]`, `["jobs", scope]`, `["job", id]`, `["playlists", scope]`, `["playlist", id]`,
  `["artists"]`, `["artist", id]`, `["albums"]`, `["album", id]`, `["likes"]`, `["history"]`, `["home"]`, `["search", q]`, `["me"]`,
  `["admin", …]`, `["spotify-imports"]`, `["spotify-import", id]`, `["ytmusic", kind, …]`, `["tokens"]`, `["devices"]`,
  `["outputs"]`, `["bridges"]`, `["uploads"]`.
- Styles: reuse `.page`, `.card`, `.field`, `.chip`.
