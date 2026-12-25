# Homejam

Self-hosted Spotify-style music app: the server downloads audio (yt-dlp, ffmpeg) and streams it to browser, PWA, desktop and
phone apps. Backend Python 3.12 + FastAPI + SQLite, frontend React + TypeScript + Vite.

The code is the specification. What it cannot tell you is in:

- [docs/architecture.md](docs/architecture.md): deliberate product decisions, how the parts work together and why. Read the
  matching section before you change playback, sync, imports or an app.
- [docs/design.md](docs/design.md): look and interaction rules. Read it before you change UI.
- [README.md](README.md): for users, with `setup.sh`. [docs/server.md](docs/server.md): configuration, deployment, backups.
  [docs/development.md](docs/development.md): layout, images, releases. [android/README.md](android/README.md): Android builds.
  [docs/ios-app.md](docs/ios-app.md): the iOS app.

## Checks

`scripts/check.sh [backend|frontend|bridge|analyzer|desktop|android|setup]` runs format check, lint, types, tests and build; without an
argument all parts. The parts you touched must be green before you are done. Never run `pytest -m network`: it hits YouTube.
After a change in `ios/`: `ios/test-core.sh` and `python3 ios/ci/check_strings.py`; the app itself is built only on GitHub.

## Conventions

- Everything in the repo is English. UI texts are English **and** German through `defineMessages` (Android: `values/` and `values-de/`).
- The app was called betterspotify until 2026-12-23. The old name only remains where data from then is taken over: `old_name.py` and
  `desktop/src/oldName.ts`, and in `AppSection.tsx`, which recognizes the old Android app. The short prefixes `bs_`, `bs-` and `ba_` of cookies, tokens and caches stay, a change would log everybody out.
- Ask before you add a dependency. Dependencies of `bridge/`, `analyzer/`, `desktop/` and `android/` stay in their own package.
- Never edit a merged Alembic migration, add a new one. `data/` and `.env` are real user data.
- Colors only through the roles of `index.css` (`bg-surface`, `text-accent`, …): the whole app changes its hue with the cover.
- Dialogs, menus and buttons come from `frontend/src/ui/`; no `alert`, `confirm` or `prompt`.
- Tracks can be private: every query for a user goes through `visibility.py`, every track event through `events.track_event`.
- Every endpoint that changes something others can see calls `publish_changed` (or publishes `track`, `job`, …) after the commit.
- TanStack Query keys start with the resource name, because server events invalidate by prefix (`events/topics.ts`).
- Only `player/session.ts` talks to `/api/player`, only `party/sync.ts` changes a party, only `events/stream.ts` opens an `EventSource`.
  Whatever makes sound or counts plays checks `role === "local"`; in a party that is `party/follower.ts` and the server.

## Change together

| When you change | also change |
|---|---|
| Output models of the API | `frontend/src/lib/types.ts`, and `Models.swift` and `Models.kt` when the apps use it |
| Error codes | `frontend/src/i18n/errors.ts`, and `ErrorText.kt` when the Android app can run into it |
| Queue rules: `player/store.ts`, `queue_rules.py`, `QueueRules.kt`, `QueueRules.swift` | `shared/queue-cases.json` |
| Typo rules: `fuzzy.py`, `frontend/src/lib/fuzzy.ts` | `shared/search-cases.json` |
| `player/session.ts` | `PlayerSync.swift` and `PlayerSync.kt`, and the other way round |
| Party: `party/sync.ts` | `PartySync.swift` and `PartySync.kt` |
| Event stream: `events/stream.ts`, `events/topics.ts` | `ServerStream.swift`, `ServerStream.kt` |
| Offline: `offline/answers.ts`, `player/playOutbox.ts` | `OfflineLibrary` and `PlayOutbox` in Swift and Kotlin |
| Changes without a connection: `offline/changes.ts`, `offline/sendChanges.ts` | `Changes` and `ChangeOutbox` in Swift and Kotlin, `shared/change-cases.json` |
| Place of the downloads: `offline/places.ts` | `SongPlace.kt` with `OfflineFiles.kt`, `SongFolders.swift`; in `pwaCaching.ts` the reading of its database |
| Format of the downloads: `OfflineSource` in `offline/files.ts` | nothing: `OfflinePlan.kt` keeps the old one on purpose |
| Colors: `index.css` | `Oklch.swift`, `ui/Theme.kt` |
| Crossfade: `player/crossfade.ts` | `Crossfade.kt`, `Crossfade.swift`, `mixer.py` of the bridge, `crossfade_ms` in `outputs.py`, for parties `PartyHub._plan` |
| Commands for the bridge: `outputs.py`, `api/bridge.py` | `channel.py` in `bridge/`; old and new versions have to fit together |
| `desktop/src/preload.cts` | `frontend/src/desktop/shell.ts` (only extend: shell and server are updated separately) |
| Names of the tags of a CD: `TAGS` in `desktop/src/cd.ts` | `CdTags` in `frontend/src/desktop/shell.ts` |
| Models of the search by sound, or how they are used: `sound.MODELS` | `analyzer/…/models.py`: a new key in both, all songs are then analyzed again; `mood_axes.json` with `scripts/mood-axes.py` |
| Protocol of the analyzer: `api/analyzer.py` | `analyzer/…/server.py` and `FakeServer` in its tests |
| Compose files of bridge and analyzer | `composeFile` in `settings/DevicesSection.tsx`, `analyzerComposeFile` in `admin/AnalyzersSection.tsx` |
| Variables or Compose files | `setup.sh` (runs with bash 3.2), `.env.example`, the tables in `docs/` |
| API of login, setup, bridges, analyzers, invites | `setup.sh` calls it |
| `android.json` of the Android app: `api/apps.py` | `scripts/release-android.sh`, `publish_android` in `setup.sh` |
| Topics: `events.TOPICS` | `frontend/src/events/topics.ts` |

## Docs and branches

- Branch off `develop`; `main` only gets merges from `develop`.
- No specs of finished work in the repo. A plan for a bigger feature may live in `docs/plans/` while it is built; the change that
  finishes it deletes the plan and moves lasting decisions to `docs/architecture.md`.
- This file is read by every model, so it only holds what cannot be seen in the code. Step-by-step rules for small local models
  belong in `.pi/guardrails/`, see [tasks/README.md](tasks/README.md).
