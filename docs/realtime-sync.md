# Feature spec: reliable realtime sync

**Status:** implemented · 2026-12-22 · Milestone M8. The manual checks of section 10 (iPhone, Android) are open.
**Extends** [SPEC.md](../SPEC.md), which is up to date (§5.2, §5.4, appendices). Where this document and SPEC.md differ, SPEC.md
counts; section 12 lists what was changed while building.

---

## 1. Goal

Every open app of a user shows the same, current state: what plays where, which devices exist, playlists, likes, history
and settings. This holds after sleep, a change of network or a server restart, without reloading the page. The same
protocol serves the PWA, a desktop shell and a native Android app.

| Target | Value |
|---|---|
| A change is visible on every connected app | < 1 s |
| Correct state after opening the app or bringing it to the foreground, server reachable | ≤ 2 s |
| An app in the foreground replaces a dead stream | ≤ 45 s, without any user action |
| A device that vanished is shown as offline | ≤ 50 s |
| Requests of an idle open app | at most one per 20 s, without a database write |

### Not included

- The Android and desktop apps themselves. Each gets its own spec; this one only provides what they need from the server.
- Waking closed apps by push (FCM, Web Push).
- Seeing or controlling other users' playback.
- Several server processes. The app stays one process with an in-process event bus.

## 2. What was wrong before

| # | Problem | Evidence |
|---|---|---|
| 1 | A stream that dies silently is never replaced. The ping is an SSE comment, which `EventSource` hides, and returning to the foreground only probes `/api/health` | Reproduced: another device plays, the page still shows nothing after 10 minutes; one `load()` repairs it |
| 2 | An older answer of `GET /api/player` replaces a newer `player` event. `revision` cannot tell them apart when only the target changed | Reproduced: "Playing on …" stays missing until the next event |
| 3 | Events missed during a gap are lost. After a reconnect only `player` is sent, not devices, tracks or jobs | Code |
| 4 | When a subscriber's queue is full, its events are dropped and nobody notices | Code (`EventBus._deliver`) |
| 5 | Presence is "the socket is open". Neither side notices a dead socket quickly, so devices are missing or stay in the list although they are gone | Code, not measured |
| 6 | Playlists, likes, history, settings and artist renames send no events | Code |
| 7 | Logging out a session or deleting a user does not close its open streams | Code (`close_streams` is only used for bridges) |
| 8 | A native app cannot send changes: it has no `Origin` header, and login only sets a cookie | Code |

## 3. Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Android app | Native (Kotlin, Media3). The server therefore offers queue actions as commands (§7) |
| 2 | Desktop app | A shell around the web app. It loads the app from the server, so login and sync work as in a browser |
| 3 | Live data | Also playlists, likes, history and home, account settings |
| 4 | Own devices that are not reachable | Greyed out with "last online …", removed after 30 days |
| 5 | When is an Android phone selectable | While the app is open, while it plays, and up to 10 minutes after a pause |

Defaults chosen while writing this spec (please object if wrong):

| # | Question | Default |
|---|---|---|
| 6 | Transport | SSE down and requests up, as today. None of the problems in section 2 comes from SSE. A WebSocket would save the answer to the ping, but needs its own login, Origin check and retry rules |
| 7 | Moving music to a device that does not answer | The music stays where it is; after 5 s "{name} does not respond" |
| 8 | Removing a device by hand | Settings → Devices. A device that is still used comes back when it connects |
| 9 | Logging out | Removes the device from the list |
| 10 | Queue logic of the web app | Stays in the frontend, because offline playback needs it. Shared test cases keep it equal to the server's (§7) |

## 4. Protocol

### 4.1 Identity and order

- **`epoch`**: random string, new at every server start.
- **`seq`** in `PlayerSession`: increases with every change of the session that clients can see, including target, notice and
  position reports. `revision` keeps its meaning: it decides whether a *change* is accepted; `seq` decides which *state* is
  newer.
- **`versions`**: one counter per topic and user, in memory. They start at 0 with every epoch.

Client rule for every `PlayerSession`, from an event or an answer: same epoch and smaller `seq` → discard. An epoch the
client does not know → accept and forget the old one. An epoch it has already replaced → discard.

### 4.2 Stream

`GET /api/events` keeps its parameters. Its events:

| Event | Data | When |
|---|---|---|
| `sync` | `{epoch, stream_id, player: PlayerSession, devices: [Device], versions: {topic: int}}` | First event of every stream |
| `ping` | `{}` | Every 20 s, also while other events flow |
| `changed` | `{topic, version, by: client_id\|null, …}` (§5) | A topic changed |
| `player`, `player_volume`, `track`, `job`, `job_item`, `spotify_import`, `spotify_import_track` | As today, `player` with `epoch` and `seq` | As today |

- `sync` and the subscription are atomic: every change is either in `sync` or arrives after it.
- `devices: {}` is replaced by `changed` with topic `devices`.
- **No event is ever dropped silently.** When a subscriber's queue is full, the server ends the stream; the client connects
  again and `sync` tells it what it missed.
- The stream ends when its login session is deleted or expires, when the password changes, and when the user is deleted.

### 4.3 Answer to the ping

`POST /api/events/alive {client_id, stream_id}` → `{epoch, seq, versions}`; 410 `stream_gone` when the server does not know
the stream.

The client sends it on every `ping`, and at once when it wakes up. It does three things with one small request:

1. **Presence:** the server knows that the app really runs.
2. **Check:** 410, no answer within 5 s, or an unknown epoch → open a new stream.
3. **Repair:** `seq` or a version is newer than what the client has 1 s later → open a new stream.

Answering the ping instead of using a timer keeps background tabs on a PC online: browsers slow their timers down to one
per minute, but still deliver events.

### 4.4 Client rules

One module owns the stream (web: `events/stream.ts`, no React). States: `connecting`, `live`, `waiting`.

| Trigger | Reaction |
|---|---|
| 40 s without any event | Close and connect again |
| `visibilitychange` to visible, `focus`, `pageshow`, `online`, Android network callback | `alive` at once (at most once per second). When the last event is older than 40 s, connect again without asking |
| Stream error or server not reachable | Connect again after 1, 2, 5, 10, then every 15 s, each ±20 %. A wake-up trigger resets this |
| 401 | Stop and check `["me"]`, which leads to the login |

- Times use the wall clock, because monotonic clocks may stand still while a device sleeps.
- **After `sync`:** apply `player` and `devices`. New epoch → mark all queries as stale. Same epoch → only the topics whose
  version differs. Only queries that are on screen are fetched at once.
- `useConnection.online` follows this module. The separate `/api/health` probe stays only for "is the track or the server
  broken" (SPEC §5).
- The start no longer calls `GET /api/player`; `sync` contains the session. Without a stream, `GET /api/player` is the
  fallback.
- **Service worker:** playlists and likes are "network first, cache after 5 s". An answer from the cache gets the header
  `X-BS-Cached: 1`; a query with it does not count as up to date and is fetched again after the next `ping`.

## 5. Live data

Every write that changes a topic increases its version for all recipients and sends `changed` after the commit.
`by` is the `X-Client-Id` header of the request; that client only takes over the version, because its own mutation already
updates its data.

| Topic | Extra fields | Recipients | Effect in the client |
|---|---|---|---|
| `playlists` | `playlist_id` | Everyone who may see the playlist before or after the change | Refetch `["playlists"]`, `["playlist", id]`, `["home"]`; follow, cover, order and tracks included |
| `likes` | `track_id`, `liked` | The user | Set `liked` in all cached tracks, refetch `["likes"]` |
| `history` | | The user | Refetch `["history"]`, `["home"]` |
| `me` | | The user | Refetch `["me"]`: language, theme and normalization apply at once |
| `devices` | | The user; for shared outputs and bridges everyone | Refetch `["devices"]`, `["outputs"]`, `["bridges"]` |
| `library` | `track_id`? | Everyone | As `track` today; also after renaming or merging artists and editing tracks |
| `jobs`, `spotify_imports` | | Owner and admins | Only the version: the data comes with the existing events |

- Private data reaches only its owner: `likes`, `history`, `me` and `devices` never go to admins of other users.
- **Bursts:** the client refetches 100 ms after the first change, then at most every 2 s while changes keep coming. Today a
  playlist import refetches every visible list twice per second.
- Downloaded playlists (SPEC §5.1) start their sync on `playlists` and `likes`, not only when their page is open.

## 6. Devices

### 6.1 Presence

- **Online** = answered the ping or reported within the last 45 s. A new stream counts as an answer.
- A closed stream makes the device offline after 10 s, unless it is back by then; `leave` does so at once.
- The rules "lost" (45 s) and "released" (10 minutes) of SPEC §5.2 stay. "Did not report" now means neither a report nor an
  `alive`; while playing only reports count.
- The tick checks every 5 s, so offline is visible after at most 50 s.

### 6.2 Known devices

New table **devices**: PK (`user_id` FK → users (cascade), `device_id` text) · `name` · `type` · `created_at` ·
`last_seen_at`. Written when a device connects, is renamed or goes offline, not on every ping. The hourly tick deletes
devices not seen for 30 days.

- `Device` gets `last_seen_at: str|null`. `GET /api/devices` lists online devices, then offline ones, newest first, then
  outputs. For an offline device, `id` is its `device_id`.
- `DELETE /api/devices/{device_id}` → 204; 409 `device_online` for a device that is online.
- Menu: offline devices are greyed out and cannot be chosen: "Last online 5 min ago" / "Zuletzt online vor 5 Min.".

### 6.3 Transfer with confirmation

1. `POST /api/player/transfer` to another client stores a pending transfer and sends the target alone
   `transfer_request {transfer_id}`. The answer is the session with `pending: Target`; the menu shows "Connecting…".
2. The target sends `POST /api/player/transfer/{transfer_id}/accept`. Only now the target changes and the old device stops.
3. Without an answer within 5 s the pending transfer ends with notice `transfer_failed`. Music and target stay as they were.

A newer transfer replaces a pending one. A transfer to the calling client itself needs no confirmation (iOS must start the
sound inside the tap). Outputs work as today.

## 7. For native apps

### 7.1 Login

- `POST /api/auth/app-login {username, password, device_name}` → `{token, user: Me}`, with the rate limit of the login. The
  token (`ba_` + 32 random bytes) is a normal login session: 30 days sliding, listed and removable in the settings.
- Requests carry `Authorization: Bearer ba_…`. When this header is present, cookies are ignored and no `Origin` is needed: a
  foreign web page cannot send the header. All user endpoints accept it, including events, audio and covers.
- API tokens (`bs_`) and bridge tokens (`bb_`) still open only their own endpoints.

### 7.2 Queue commands

`POST /api/player/command {client_id, command_id, type, …}` → `PlayerSession`. The server applies the command to the current
session, so there is no `player_conflict`.

| `type` | Fields |
|---|---|
| `play_context` | `track_ids` (≤ 1000), `index`, `context` |
| `play_next`, `add_to_queue` | `track_ids` |
| `remove`, `move` | `queue_revision`, `index` / `from`, `to`; 409 `player_conflict` when the queue changed meanwhile |
| `shuffle`, `repeat` | `on` / `mode` |
| `play`, `pause`, `next`, `previous` | |
| `seek` | `position_ms`, `position_revision` |
| `ended` | `position_revision`; only from the active client, ignored when the position was moved meanwhile |

- The server remembers the last 50 `command_id`s per user, so a repeated request changes nothing.
- Behaviour is exactly that of `player/store.ts`. `shared/queue-cases.json` describes start state, command and result; pytest
  and vitest run the same file, later the Android app too. Shuffle cases fix the permutation.
- The web app keeps `PATCH /api/player`. Both ways change the same session with the same `revision`.
- `claim`, `progress`, `transfer` and `blocked` work for every kind of client.

### 7.3 Requirements for the Android app (for its own spec)

The app was built on 2026-12-22 around the web app, see SPEC §5.6. It logs in with the cookie of the page and uses `PATCH` and
`claim` instead of commands; the app login and the commands stay for other native clients.

- `client_id` per process, `device_id` per installation, `type` `phone` or `tablet`, real `volume`.
- In the foreground: stream open. In the background: stream open while a media service runs, which is while playing and up to
  10 minutes after a pause. Otherwise `leave` and close it.
- Client rules of §4.4; a network change opens a new stream at once.

## 8. Phases

Each phase is usable on its own. Phase 1 fixes the reported problem.

| Phase | Result | Slices |
|---|---|---|
| **1 Reliable** | The state is right after sleep, network change and restart | a) `epoch`, `seq`, `versions`, `sync`, `ping`, full queue ends the stream · b) `alive`, presence, streams end with the login · c) `events/stream.ts` with the rules of §4.4 · d) `session.ts`: order by `seq`, start from `sync` |
| **2 Devices** | Offline devices visible, safe transfer | a) table, API, cleanup · b) menu and settings · c) transfer with confirmation |
| **3 Live data** | Playlists, likes, history, settings live | a) topics on the server · b) handling in the client, bursts, service worker header |
| **4 Native apps** | Server is ready for Android | a) app login, bearer sessions · b) commands with shared test cases |

## 9. Acceptance criteria

**Phase 1**
- [ ] A stream that is cut without an error is replaced within 45 s in the foreground, and within 2 s after a wake-up
- [ ] B wakes up while A plays: B shows track, position and "Playing on A" within 2 s
- [ ] An older `GET /api/player` answer never replaces a newer event, also when only the target changed
- [ ] Restarting the server while A plays: A plays on, B shows it again within 20 s
- [ ] A subscriber with a full queue ends up with the correct state
- [ ] Reconnecting without missed changes causes no request besides the stream itself
- [ ] A hidden desktop tab that is paused stays selectable for 10 minutes
- [ ] Removing a login session ends its stream within 1 s

**Phase 2**
- [ ] A phone in flight mode is greyed out after at most 50 s and online again within 2 s after coming back to the foreground
- [ ] A reconnect of less than 10 s never makes a device flicker
- [ ] Transfer to a device that does not answer: the music never stops, a notice appears after 5 s

**Phase 3**
- [ ] Like, playlist change, theme and a counted play appear on the second device within 1 s
- [ ] A collaborator sees added tracks and a new order without reloading
- [ ] No user receives another user's private topics, not even an admin
- [ ] Importing 100 tracks causes at most one refetch per 2 s and visible list

**Phase 4**
- [ ] A client with only a bearer token can log in, stream, play, control and be controlled
- [ ] Both implementations pass every shared queue case
- [ ] A request with a cookie and without `Origin` is still refused

## 10. Tests and manual checks

- Backend: injected clock, two clients through the test client, no sleeping. Race test for `sync` against a parallel change.
- Frontend: `stream.ts` with a fake `EventSource` and fake timers: silent death, wake-up, 410, epoch change, backoff. The two
  reproductions of section 2 become regression tests.
- Load check before and after: 20 streams, one import of 100 tracks; count requests and measure the time from the change to
  the event.
- **Manual check (human):** iPhone PWA and Android Chrome: lock for 5 minutes while the PC plays, unlock; switch between
  Wi-Fi and mobile data; Tailscale off and on.

## 11. Changes to SPEC.md

- §1 non-goals: "No native apps" · §5.2: presence, transfer, order by `seq`, server commands · §6.2: device settings
- §8: app tokens, Origin rule, streams end with the login · §9: new milestone · §10: remove "native apps (Capacitor)"
- §11: decision 31 stays for iOS; add the decisions of section 3
- Appendix A: `devices` (next free migration number) · B: `sync`, `ping`, `changed`, `alive`, devices, transfer, app login,
  commands · C: `stream_gone` (410), `device_online` (409)
- playback-devices.md §5.1: "one implementation of the queue logic" no longer holds

## 12. Changes made while building

- `alive` only carries `stream_id`; the server knows which client the stream belongs to.
- Versions are sent as the SSE `id` `{topic}:{version}` with every event that belongs to a topic, not inside `changed`. So `track`
  and `job` keep their data.
- `by` is only used for `likes` and `me`, where the page has updated everything itself. For the other topics it fetches the lists
  once more; that also covers changes the page did not expect, such as an import into a playlist.
- After a dropped connection the browser's own reconnect (about 3 s) stays in use; the growing pauses apply only when the
  browser has given up.
- Refetching starts 0.5 s after a change, as before, and slows down to every 2 s in bursts.
- Paused music that loses its device needs no notice. With exact presence, every phone put away after a pause would show
  "no longer connected" on the PC.
- `transfer_failed` raises `revision`, so clients can tell two failures apart.
- The `seek` command has no `position_revision`: the last seek wins.
- **Time limits for requests** were added after a test in a real browser. A request on a connection that died silently never
  ended; over HTTP/1.1 a few of them blocked every other request, and a hanging player request stopped the synchronization.
- A refetch that failed or was answered from the cache of the service worker is repeated with the next ping. Without that, a
  change stayed invisible when its event arrived but the data did not.
- After the connection was really lost (banner), all visible queries are fetched again, as before, because not every query belongs
  to a topic.
- `removeFromQueue` in `player/store.ts` kept a wrong index when an entry before the current one was removed. The user interface
  never does that; the shared test cases found it.

Measured on this PC with a real server: a change reaches another app in about 5 ms and 20 open apps in at most 6 ms; 23 idle
streams use 0.2–0.3 % of one core. In a real browser (Brave) the page was up to date 1 s after waking up from a silent cut, and an idle page
sent only one `alive` in 21 s.
