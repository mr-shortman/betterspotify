# betterspotify: rules for agents

Self-hosted Spotify-style music app: users paste YouTube links, the server downloads the audio (yt-dlp, ffmpeg) and
streams it to browser and PWA. Backend Python 3.12 + FastAPI + SQLite, frontend React + TypeScript + Vite.
What is built and why: [SPEC.md](SPEC.md) (appendix A: schema, B: API, C: error codes). Commands and setup:
[README.md](README.md).

## Where things are

| Path | Content |
|---|---|
| `backend/src/betterspotify/` | Backend package, module list in SPEC §7.1 |
| `backend/src/betterspotify/api/` | One router per area; every module with `router` is included automatically |
| `backend/src/betterspotify/migrations/versions/` | Alembic migrations |
| `backend/tests/` | pytest, no network |
| `frontend/src/` | Frontend, structure in SPEC §7.2 |
| `frontend/src/lib/types.ts` | API types, mirror of SPEC appendix B |
| `bridge/` | Bridge for speakers in the home network, own package (SPEC §5.3); the only place for its dependencies |
| `desktop/` | Desktop app (Electron, SPEC §5.5), own package; its interface to the web app is mirrored in `frontend/src/desktop/shell.ts` |
| `android/` | Android app (SPEC §5.6), own Gradle project; the only place for its dependencies ([android/README.md](android/README.md)) |
| `shared/queue-cases.json` | Queue rules as test cases for `player/store.ts`, `queue_rules.py` and `QueueRules.kt`: change all together |
| `shared/search-cases.json` | Typo rules of the search as test cases for `fuzzy.py` and `frontend/src/lib/fuzzy.ts`: change all together |
| `shared/app-messages.json` | Examples of every message from the page to the Android app: change with `native/app.ts` and `web/Protocol.kt` |
| `docs/design.md` | Design system of all apps: colors, type, shapes, interaction rules |
| `frontend/src/i18n/` | `defineMessages`/`useT`, `errors.ts` with all error codes |
| `tasks/` | Task files and workflow scripts ([tasks/README.md](tasks/README.md)) |
| `docker/`, `compose.yaml` | Image and deployment |

## Commands

| Command | When |
|---|---|
| `cd backend && uv run pytest -q` / `uv run mypy` / `uv run ruff check . && uv run ruff format .` | after every backend change |
| `cd frontend && pnpm typecheck && pnpm test` | after every frontend change |
| `cd bridge && uv run pytest -q` / `uv run mypy` / `uv run ruff check . && uv run ruff format .` | after every bridge change |
| `cd desktop && pnpm typecheck && pnpm test` | after every desktop change |
| `cd android && ./gradlew testDebugUnitTest lintDebug` | after every Android change (needs `JAVA_HOME` and `ANDROID_HOME`) |
| `scripts/check.sh` | before "done": everything (format check, lint, types, tests, frontend build) |
| `cd backend && uv run pytest -m network` | **do not run**: hits YouTube |

## Rules

- Everything in English: identifiers, comments, docs, commit messages, log and API messages. UI texts in English **and**
  German via `defineMessages` (SPEC §6.3), never hard-coded strings in components.
- Follow SPEC appendix A/B/C exactly: table and column names, paths, JSON field names, status values, error codes. If the
  spec is wrong or missing something, do the minimal sensible thing and report it in the task report.
- No new dependencies: do not edit `backend/pyproject.toml` dependency lists, `backend/uv.lock`,
  `frontend/package.json` dependencies, `frontend/pnpm-lock.yaml`, `desktop/package.json` dependencies,
  `desktop/pnpm-lock.yaml`, `bridge/pyproject.toml` dependency lists, `bridge/uv.lock` or
  `android/gradle/libs.versions.toml`.
- Only change the files the task names. If more is needed, explain why in the report.
- Never delete or weaken existing tests to make them pass.
- Tests never touch the network: YouTube is replaced by the fake downloader (`backend/tests/fakes.py`), audio by
  ffmpeg-generated test tones.
- Schema changes only through a new Alembic migration in `migrations/versions/` (never edit a merged migration).
- Errors from the API: `raise AppError(status, code, message)` from `betterspotify.errors`, codes from appendix C.
- Do not touch `data/`, `.env*`, `.pi/`, `tasks/*.sh`.
- Backend tests: shared fixtures live in `backend/tests/conftest.py`, helpers in `tests/helpers.py`, `tests/fakes.py`,
  `tests/media_helpers.py`. Only the tasks that create them change them; other tasks put local helpers into their own
  test file.
- Frontend: TanStack Query keys start with the resource name (`["tracks", params]`, `["track", id]`, `["jobs", scope]`,
  `["job", id]`, `["playlists", scope]`, `["playlist", id]`, `["artists"]`, `["artist", id]`, `["albums"]`,
  `["album", id]`, `["likes"]`, `["history"]`, `["home"]`, `["search", q]`, `["me"]`, `["admin", …]`,
  `["spotify-imports"]`, `["spotify-import", id]`, `["ytmusic", kind, …]`, `["tokens"]`, `["devices"]`, `["outputs"]`,
  `["bridges"]`, `["uploads"]`), so server events can invalidate by prefix. Reuse `src/ui/` components (dialog, menu, button) instead of
  new ones. No `alert`, `confirm` or `prompt`: use the dialog component. Component tests use `src/test/render.tsx`.
- Look: follow [docs/design.md](docs/design.md). Only the color roles of `index.css` (`bg-surface`, `text-accent`, …), never fixed colors:
  the whole app changes its hue with the cover. Reuse `.page`, `.card`, `.field`, `.chip` and `ui/`.
- Player: components call store actions and `playerSync`; only `player/session.ts` talks to `/api/player`, and
  `BackgroundSession.kt` while the page of the Android app sleeps. A change of one of the two usually concerns the other. Whatever makes
  sound or counts plays checks `role === "local"` (SPEC §5.2).
- Live data (SPEC §5.4): every endpoint that changes something others can see calls `publish_changed` (or publishes `track`, `job`
  …) after the commit. A new topic needs an entry in `events.TOPICS` and in `events/topics.ts`. Only `events/stream.ts` opens an
  `EventSource`.
- Match the style of the surrounding file. No comments that only describe the change.

## Working with tasks

Larger work runs through task files in [tasks/](tasks/README.md): Qwen implements (`/implement NNN` in pi), DeepSeek
reviews (`/review NNN`, or `tasks/review.sh NNN`). The task file is the only channel between them: report and findings
go there, not into chat. Done means: `scripts/check.sh` green, all acceptance criteria met, report written.

The base branch is `develop`: each task branches off `origin/develop` as `task/NNN` and is merged back after review with
`tasks/merge.sh NNN`. Never commit directly to `main` or `develop`, except new task files.
