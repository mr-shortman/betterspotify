# Feature spec: play on other devices

**Status:** implemented · 2026-12-22 · Milestone M7. The manual checks of section 11 (iPhone, real speakers) are open.
**Extends** [SPEC.md](../SPEC.md), which is up to date (§5.2, §5.3, appendices). Where this document and SPEC.md differ,
SPEC.md counts; section 13 lists what was changed while building. Presence, the order of events and transfers were reworked in
[realtime-sync.md](realtime-sync.md).

---

## 1. Goal

Like Spotify Connect, but for betterspotify: music plays on one device and every other device of the same user shows and
controls it. The user moves the music between phone, PC, a player connected to the stereo, Chromecast and Sonos/DLNA
speakers without losing queue or position.

**Example:** Music runs on the PC. The user walks to the kitchen, opens betterspotify on the phone, sees "Playing on
Chrome on Linux", skips a track (the PC skips), then picks "Kitchen" in the device menu. The Sonos speaker continues at
the same second and the PC goes silent.

### Not included

- Spotify Connect / librespot: it only plays Spotify content and cannot play betterspotify tracks.
- Synchronizing several devices ourselves. Groups made in the Google Home or Sonos app can be used (§6.3).
- Controlling another user's session, listening together ("Jam").
- Starting music on an iPhone whose app is closed or suspended. iOS does not let a web app do this.
- An AirPlay integration. iOS and macOS offer AirPlay for the browser's audio themselves.

## 2. Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Targets | Browser/PWA, own player (Raspberry Pi, mini PC), Chromecast/Google, Sonos, DLNA |
| 2 | Tapping a track while another device is active | The active device plays it. One active device per user, all others are remote controls |
| 3 | Active device disappears | Pause, keep queue and position. The next play happens on the device where the user taps |
| 4 | Who sees a device | Only the user it belongs to |
| 5 | How a speaker gets into an account | Every user adds found speakers to their own account. The same speaker may be in several accounts; whoever starts last takes it over |
| 6 | Network | The server is **not** in the same network as the speakers, so a **bridge** runs at home (§6) |
| 7 | Multiroom | Only groups that already exist in the speaker's own app |

Defaults chosen while writing this spec (product behaviour, please object if wrong):

| # | Question | Default |
|---|---|---|
| 8 | Active device stays paused | After 10 minutes it is released, so tapping play on the way does not start the PC at home |
| 9 | Moving paused music | It stays paused on the new device |
| 10 | Volume | Belongs to the device, does not move with the music |
| 11 | Two devices played independently while one was offline | The most recent user action wins, the other one pauses (§3.4) |
| 12 | Speakers of a bridge | Its owner can switch off that other users may add them; default is on |

## 3. Behaviour

### 3.1 Terms

- **Session**: the playback state of one user (queue, track, position, shuffle, repeat, playing). It lives on the server.
- **Client**: one open page of the web app, with a random `client_id` per page load (kept in memory).
- **Browser device**: one browser or installed PWA, with a `device_id` in localStorage. Several tabs are several clients
  but one entry in the device menu; choosing it picks its most recently connected client.
- **Output**: a speaker or local audio output behind a bridge.
- **Target**: a client or an output. The **active target** is the one that produces sound; at most one per session.

### 3.2 Rules

1. **No active target:** play on a client makes this client the active target.
2. **Another target is active** (playing or paused): every player control on every client acts on the active target. That
   includes starting a track or playlist, queue changes, shuffle, repeat, seek, volume and keyboard shortcuts.
3. **Transfer:** choosing a device in the menu makes it active at the current position. The old target stops. Playing
   music keeps playing, paused music stays paused.
4. **Lost:** the active target is lost when its page closes, when it was offline for 45 s, or when it is playing and did
   not report for 45 s. The session is then paused at the last reported position and has no active target.
5. **Released:** after 10 minutes of pause the session has no active target any more. Nothing else changes.
6. **Playback never starts automatically** after opening or reloading the app (SPEC §5 stays valid).
7. **Track deleted or source replaced:** same behaviour as today, on the active target.

### 3.3 A browser refuses to start

Browsers may block sound in a page nobody has clicked yet. If `play()` is rejected with `NotAllowedError` after a
transfer or a remote command, the target pauses the session with notice `play_blocked`. The target shows a dialog
"Tap to play here" whose button starts playback; the controlling client shows a toast "Tap play once on {device}".

### 3.4 Offline

- The active client keeps playing without a connection as today (buffer, downloaded tracks). The server considers it lost
  after 45 s.
- A client that is only a remote control and loses the connection becomes local: it keeps the last known session paused
  and can play downloaded tracks.
- When a client reconnects while it is playing, it **claims** the session and sends the age of its last user action
  (start, play, seek, skip). If nobody else is active, or the other target's last user action is older, the client becomes
  the active target with its own state. Otherwise it pauses and shows the server's session.
- When it reconnects paused, the server's session wins, unless the local state was changed offline and the server's
  revision is still the one the client last saw; then the local state is sent.

### 3.5 Volume

Each device has its own volume. The slider always shows and sets the volume of the active target. iOS does not allow web
apps to set the volume, so those targets report `volume: null` and the slider is disabled on all clients. Changes made
with the speaker's own buttons appear in the app.

### 3.6 History

A play is counted once, by the side that produces the sound: the active client as today; for outputs the server (§6.5).
Remote-controlling clients never post history.

## 4. User interface

- **Device button** (lucide `MonitorSpeaker`) in the player bar and the full-screen player. It is green while another
  device is active.
- **"Playing on {name}"**, a green line below the track in the player bar, mini player and full-screen player, shown on
  every client that is not the active target. Tapping it opens the device menu.
- **Device menu** (popover on desktop, bottom sheet below 768 px):
  - The active device on top with its volume slider
  - "This device"
  - Other online browser devices and the user's outputs. Unreachable outputs are greyed out: "Not reachable"
  - "Set up speakers", which opens the settings section
- **Notices** (toast): active device lost ("{name} is no longer connected"), speaker taken over ("{name} is used by
  someone else"), playback blocked (§3.3), 3 broken tracks in a row.
- **Settings → Devices:**
  - Name of this device (1–50 characters). Default from browser and system: "Chrome on Linux", "iPhone"
  - *Speakers:* all found speakers grouped by bridge, each with add/remove
  - *Bridges:* own bridges with online status, last seen, "Other users may add these speakers", rename and delete; "Add
    bridge" shows the token once, together with the compose file and the steps from the README
- All texts in English and German through `defineMessages`.

## 5. Session on the server

### 5.1 Principles

- The server holds the only valid session. Every change increases `revision`, a change is only accepted for the current
  revision.
- The queue logic of `player/store.ts` stays in the frontend. A client applies an action to its copy at once and sends the
  resulting changes; there is no second implementation of shuffle, "play next" and so on in Python. The server only
  computes "next track", which it needs for outputs.
- Transport is the existing SSE stream down and normal requests up. No WebSocket.
- Active target, presence, last report and last user action are kept in memory (the app is one process). State and
  revision are in the database. After a server restart a playing target gets `not_active` on its next report and claims
  the session again (§3.4), so the music continues.

### 5.2 Position

`position_ms` in every answer is the position at the moment the answer is built: last reported position plus elapsed time
while playing, at most the track duration. Clients count on from there with `performance.now()`, so clocks never need to
match.

`position_revision` is the revision at which the position was last set on purpose (seek, new track, restart). The active
target jumps only when this number changes; toggling shuffle from another device therefore never causes a skip in the sound.

### 5.3 Objects

```
PlayerSession {revision, queue_revision, index, track_id: int|null, context: PlayerContext, shuffle, repeat,
               is_playing, position_ms, position_revision, duration_ms: int|null, active: Target|null,
               notice: "target_lost"|"taken_over"|"play_blocked"|"tracks_failed"|null, notice_name: str|null}
PlayerQueue   {queue_revision, queue: [track_id], original_queue: [track_id]|null}
Target        {kind: "client"|"output", id: str, device_id: str|null, name,
               type: "desktop"|"phone"|"tablet"|"player"|"cast"|"sonos"|"dlna", volume: float|null}
Device        Target + {online: bool, active: bool, is_group: bool}
Bridge        {id, name, shared, online, last_seen_at, created_at}
Output        {id, bridge: {id, name}, kind: "local"|"cast"|"sonos"|"dlna", name, model, is_group, online, added: bool}
```

`queue_revision` is the revision of the last queue change. A client that knows a different value loads
`GET /api/player/queue` and then missing tracks through `GET /api/tracks?ids=`. For `kind: "client"`, `id` is the
`client_id`; for outputs it is the output id as a string.

### 5.4 API (`api/player.py`, `api/devices.py`)

| Method & path | Body | Response |
|---|---|---|
| GET `/api/player` | | `PlayerSession` |
| GET `/api/player/queue` | | `PlayerQueue` |
| PATCH `/api/player` | `{client_id, base_revision, automatic: bool = false, changes: {queue?, original_queue?, index?, context?, shuffle?, repeat?, is_playing?, position_ms?}}` | `PlayerSession`; 409 `player_conflict` |
| POST `/api/player/transfer` | `{kind, id}` | `PlayerSession`; 404 `device_not_found`; 409 `device_offline` |
| POST `/api/player/progress` | `{client_id, position_ms, duration_ms, is_playing, volume: float\|null}` | `PlayerSession`; 409 `not_active` |
| POST `/api/player/claim` | `{client_id, action_age_ms, is_playing, position_ms, state: PlayerQueue fields + index, context, shuffle, repeat}` | `PlayerSession` (the caller compares `active.id` with its own id) |
| POST `/api/player/blocked` | `{client_id}` | `PlayerSession` (paused, notice `play_blocked`); 409 `not_active` |
| PUT `/api/player/volume` | `{volume: 0..1}` | 204; 409 `no_active_device`; 409 `volume_not_supported` |
| POST `/api/player/leave` | `{client_id}` | 204, also for unknown ids |
| GET `/api/devices` | | `[Device]`: online browser devices and all added outputs |
| GET `/api/outputs` | | `[Output]`: own bridges and bridges with `shared = true` |
| PUT / DELETE `/api/outputs/{id}/added` | | 204; 404 `output_not_found` |
| GET / POST `/api/bridges` | POST `{name}` | `[Bridge]` / 201 `Bridge + {token}` (token only here) |
| PATCH / DELETE `/api/bridges/{id}` | `{name?, shared?}` | `Bridge` / 204; owner only, otherwise 404 `bridge_not_found` |

All need the session cookie. Setting `shared` to false removes the speakers from other users' accounts.

Rules for `PATCH /api/player`:

- `queue` at most 1000 ids and only together with `index`; `index` within the resulting queue, or −1 for an empty one,
  otherwise 422.
- If the current entry changes and `position_ms` is missing, the position becomes 0. `position_revision` changes when
  `position_ms` is present or the current entry changes.
- `is_playing: true` without an active target makes the calling client active.
- `automatic: true` marks "track ended, next one" and is not a user action. Only the active client may send it (409
  `not_active`).
- On `player_conflict` the client loads the session, runs the user's action **once** more on it and sends again. An
  `automatic` change is dropped instead.

### 5.5 Events and presence

`GET /api/events` gets the query parameters `client_id`, `device_id`, `name`, `type`, `volume`. A connection with a
`client_id` registers the client. New events:

| event | data | When |
|---|---|---|
| `player` | `PlayerSession` | right after connecting; on every revision; on change of active target or notice; when a report differs by more than 2 s from the expected position |
| `player_volume` | `{volume}` | volume changed; the active client applies it |
| `devices` | `{}` | device came, went or was renamed; clients invalidate `["devices"]` |

- ⚠️ **These events go only to the user's own clients.** `EventBus._recipients` currently delivers every user event to all
  admins as well. `Event` gets a field `private: bool = False`; private events skip the admin rule. Without it an admin's
  player would follow other users' sessions.
- The active client reports every 10 s while playing and immediately after start. The answer contains the session, so
  missed events are repaired within 10 s even if the SSE connection is dead (likely on iOS in the background).
- A client is online while its SSE connection is open or its last report is at most 45 s old. `pagehide` sends
  `/api/player/leave` with `fetch(…, {keepalive: true})`; `pageshow` from the back/forward cache registers again.
- A check every 5 s applies the rules "lost" and "released" (§3.2).

### 5.6 Frontend

| Part | Change |
|---|---|
| `player/session.ts` (new) | Connection between store and server: apply `PlayerSession`, send changes one request at a time (waiting changes are merged), conflict handling, reports, claim, leave |
| `player/store.ts` | New field `role: "local" \| "remote"`; actions stay as they are. `playContext` keeps at most 1000 tracks: up to 100 before the clicked one, the rest after it |
| `player/engine.ts` | Produces sound only with `role = "local"`, otherwise pauses its elements; reports `NotAllowedError` separately |
| `player/persistence.ts` | localStorage copy stays for offline starts, plus `revision` and `changed_offline`; the 15 s push and "newest timestamp wins" are removed |
| `player/history.ts`, `mediaSession.ts` | Only active with `role = "local"` |
| `player/DeviceMenu.tsx`, `DeviceButton.tsx`, `ActiveDeviceLine.tsx` (new) | §4 |
| `settings/DevicesSection.tsx` (new) | §4 |
| `lib/device.ts` (new) | `client_id`, `device_id`, name and type of this device |

While remote, the store's `positionMs` is advanced once per second. The slider sends a seek when it is released and the
volume at most 5 times per second. TanStack Query keys: `["devices"]`, `["outputs"]`, `["bridges"]`.

## 6. Bridge

A small program in the home network (Raspberry Pi, NAS, mini PC). It connects **outwards** to the server, finds speakers
and gives them the audio. It is needed because the server cannot reach the speakers, and the speakers know neither the
login nor Tailscale.

```
phone / PC ──HTTPS──> server <──HTTPS (bridge connects)── bridge ──LAN──> Chromecast, Sonos, DLNA
                                                            └── mpv ──> stereo (local output)
```

### 6.1 Setup

- Own package `bridge/` with its own `pyproject.toml` and `uv.lock`, own image, `compose.bridge.yaml`. Python 3.12.
- New dependencies, **only in `bridge/`**: `httpx`, `PyChromecast`, `soco`, `async-upnp-client`; system packages `mpv` and
  `ffmpeg`. Backend and frontend get none.
- Docker with `network_mode: host` on Linux; finding speakers (mDNS, SSDP) does not work otherwise. For the local output
  the container gets `/dev/snd`.
- The bridge host must reach the server, so with the current setup it has to be **in the tailnet**. The README explains it.

| Variable | Default | Meaning |
|---|---|---|
| `SERVER_URL` | required | e.g. `https://music.example.ts.net` |
| `BRIDGE_TOKEN` | required | from the settings page |
| `LOCAL_OUTPUT` | empty = off | ALSA device for mpv, e.g. `default` |
| `LOCAL_NAME` | host name | Name of the local output |
| `HTTP_PORT` | `8010` | Port from which speakers fetch the audio |
| `LAN_IP` | detected | Address speakers use, for hosts with several networks |

### 6.2 Audio

- Speakers load `http://{LAN_IP}:{HTTP_PORT}/a/{secret}/{track_id}.m4a`. The bridge passes the request, including `Range`,
  on to the server with its token and streams the answer through. `secret` is random per loaded track and stops working
  15 minutes after the track was replaced. Covers work the same way (`/c/{secret}/{youtube_id}.jpg`).
- The file name must end in `.m4a` and the answer must have `Content-Type: audio/mp4`; some speakers judge by the ending.
- **DLNA** devices that do not list `audio/mp4` in `GetProtocolInfo` get `…/{track_id}.mp3`, converted on the fly with
  ffmpeg (192 kbit/s). Seeking restarts the conversion at the new position.
- There is no cache on the bridge. A short gap between tracks is accepted.

### 6.3 Outputs

| Kind | Library | Notes |
|---|---|---|
| `local` | mpv through its JSON IPC socket | Volume normalization of the user applies (gain in mpv). Added to the bridge owner's account automatically |
| `cast` | PyChromecast, default media receiver | Google Home groups appear as own devices, `is_group = true`. Title, artist and cover are sent |
| `sonos` | soco | One output per room. Playing in a room that belongs to a Sonos group plays in the whole group; the name then shows "Kitchen + 2" |
| `dlna` | async-upnp-client | Every `MediaRenderer` that is not a Sonos device. Best effort: quality differs a lot between devices |

No normalization for cast, sonos and dlna, because it would move the speaker's real volume with every track.

### 6.4 Protocol (`api/bridge.py`)

Authentication only with `Authorization: Bearer {token}`; cookies are ignored. The prefix `/api/bridge/` is therefore
exempt from the Origin check, like the shortcut endpoint. Tokens are `bb_` + 32 random bytes, stored as HMAC (SPEC §8).
401 `invalid_bridge_token`.

| Method & path | Content |
|---|---|
| GET `/api/bridge/events` | SSE, event `command`, a `ping` comment every 15 s |
| PUT `/api/bridge/outputs` | Complete list `[{external_id, kind, name, model, is_group, volume}]`, at start and on every change |
| POST `/api/bridge/report` | `{external_id, play_id, status: "playing"\|"paused"\|"ended"\|"error"\|"taken_over", position_ms, duration_ms, volume}` |
| GET `/api/bridge/tracks/{id}/stream`, `/api/bridge/covers/{youtube_id}` | As for users |

```
command {external_id, action: "load"|"play"|"pause"|"seek"|"volume"|"stop", play_id,
         track?: {id, youtube_id, title, artist, album, duration_ms, gain_db: float|null}, position_ms?, volume?}
```

- `play_id` is new for every `load`. Reports with an old `play_id` are ignored, so a late "ended" cannot skip a track.
- Reports: immediately on every change, every 5 s while playing.
- After the bridge reconnects, the server sends `load` again only if the output does not play the wanted `play_id`
  (the bridge reports all running outputs first), otherwise just `play`/`pause`/`seek` where needed.
- Without a connection for 45 s the bridge stops its outputs; the server has paused the session by then (§3.2).

### 6.5 Server side of outputs

- **`ended`:** the server chooses the next track (repeat one / all / off, only `ready` tracks) and sends `load`. At the end
  of the queue it pauses.
- **`error`:** next track; after 3 errors in a row pause with notice `tracks_failed`.
- **Paused, resumed or volume changed at the speaker:** taken over into the session.
- **`taken_over`** (another app uses the speaker) or **another betterspotify user starts on the same output:** the previous
  session pauses, has no active target and gets notice `taken_over`. The name of the other user is not shown.
- **History:** time between two `playing` reports of the same `play_id`, at most 10 s each, is added up. The play is stored
  at the threshold of SPEC §4.

## 7. Database (one migration per phase)

- **player_state**: new column `revision` int not null default 0. `volume` in the stored JSON is ignored from now on.
- **bridges**: `id` int PK · `owner_id` FK → users (cascade) not null · `name` text not null (1–50) · `token_hash` text not
  null unique · `shared` bool not null default true · `created_at` · `last_seen_at` null
- **outputs**: `id` int PK · `bridge_id` FK → bridges (cascade) not null · `external_id` text not null · `kind` text not
  null · `name` text not null · `model` text null · `is_group` bool not null default false · `last_seen_at` · unique
  (`bridge_id`, `external_id`)
- **user_outputs**: PK (`user_id`, `output_id`), both FK (cascade) · `created_at`

Outputs that were not seen for 30 days and are in nobody's account are deleted by the hourly tick. Browser devices are
not stored in the database.

`GET/PUT /api/player-state` are removed together with the switch of the frontend. An old cached page then gets 404 for its
background push, which it already ignores.

## 8. Error codes

| Code | Status | Meaning |
|---|---|---|
| `player_conflict` | 409 | The session changed meanwhile |
| `not_active` | 409 | This client is not the active target |
| `no_active_device` | 409 | Volume without an active target |
| `volume_not_supported` | 409 | The target's volume cannot be set |
| `device_not_found`, `output_not_found`, `bridge_not_found` | 404 | |
| `device_offline` | 409 | The target is not reachable |
| `invalid_bridge_token` | 401 | |

## 9. Phases

Each phase is usable on its own.

| Phase | Result | Task slices (one task file each) |
|---|---|---|
| **1 Connect** | Phone, PC and tablet control each other | a) private events, client registration, presence · b) session: model, migration, `GET/PATCH /api/player`, queue · c) progress, claim, transfer, leave, lost/released · d) `lib/device.ts`, `player/session.ts`, store role · e) engine, history, media session, persistence · f) device menu, button, line, notices · g) device name in settings, remove `/api/player-state` |
| **2 Bridge + own player** | Raspberry Pi at the stereo plays | a) bridges, outputs, user_outputs, their API · b) bridge protocol on the server, next track, history · c) `bridge/` skeleton, connection, audio proxy, checks in `scripts/check.sh` · d) mpv output · e) settings UI · f) image, compose file, README |
| **3 Chromecast** | Google speakers and groups | a) discovery and playback · b) takeover, volume, groups |
| **4 Sonos, DLNA** | Sonos rooms and groups, other renderers | a) Sonos · b) DLNA with MP3 fallback |

Before phases 3 and 4 a person tries a 20-line script that plays one m4a file from the library on the real speaker. If that
fails, the audio format is clarified first.

## 10. Acceptance criteria

**Phase 1**
- [ ] A plays; B shows track, position (±2 s) and "Playing on A" within 1 s
- [ ] Pause, next, seek, shuffle, queue changes and volume on B take effect on A within 1 s
- [ ] B starts a playlist → A plays it, B stays silent
- [ ] Transfer A → B continues at the same position (±2 s); A is silent
- [ ] Closing A's tab pauses the session; play on B plays on B
- [ ] A cut off from the network while playing: paused after at most 50 s, position kept
- [ ] Paused for 10 minutes: play on B plays on B
- [ ] Two simultaneous changes: one is repeated on top of the other, neither is lost
- [ ] Two tabs in one browser never play at the same time
- [ ] An admin receives no `player` events of other users
- [ ] Each play appears exactly once in the history
- [ ] Offline playback of downloaded lists works as before; reconnecting follows §3.4

**Phases 2–4**
- [ ] A new bridge is online in the settings within 10 s after its start
- [ ] A speaker shows up for users only after they added it
- [ ] An output plays a whole queue, including repeat and shuffle, with all browsers closed
- [ ] Restarting the server or the bridge leaves no session that shows "playing" without sound for longer than 50 s
- [ ] User B starts on user A's speaker → A's session is paused with a notice
- [ ] A deleted bridge cannot connect or load audio any more

## 11. Tests and manual checks

- Backend: time-based rules with an injected clock, no sleeping. Two clients and a fake bridge through the test client.
- Frontend: `session.ts` against a fake server (conflict, claim, merged changes), engine with role `remote`.
- Bridge: fake outputs and a fake server; no real network in tests.
- **Manual check (human), iPhone:** remote-controlling with the screen locked and unlocked; whether a playing PWA in the
  background accepts commands (via SSE or at the latest with the 10 s report); transfer to an iPhone that has the app open.
- **Manual check (human), speakers:** each real model: play, seek, volume, group, takeover by the speaker's own app.

## 12. Changes to SPEC.md after approval

- §1 non-goals: remove "no Sonos/Chromecast/DLNA"
- §5: "Remember playback state" is replaced by the session; new §5.2 with §3–5 of this document
- §6.2 settings, §7 modules, §8 bridge token and Origin exception, §9 milestone M7
- §10: remove "Continue on another device"
- §11: decision 17 (newest `updated_at` wins) is replaced; add the decisions of section 2
- Appendices A, B, C: sections 5–8 of this document
- AGENTS.md: `bridge/` with its commands, new query keys

## 13. Changes made while building

- `POST /api/player/progress` also carries `position_revision`. Without it a report sent just before a seek or a skip would
  set the position back.
- `GET /api/bridge/events` starts with the comment `connected`; the bridge reports only after it. The headers of the stream
  arrive before the server has registered the connection.
- "Track ended" is dropped after a conflict only when the position was moved meanwhile. Otherwise it is repeated, because
  nobody would start the next track.
- Paused offline changes are not sent while another device is active (§3.4): they would replace the music playing there.
- A play that moves to another device is counted at most once: from the threshold on the first device has counted it.
- The active output and its `play_id` are stored in `player_state`, so music on a speaker survives a server restart.
- A report that contradicts the last command is ignored for a few seconds, because it may have been on its way.
- The MP3 address contains the start position: `/a/{secret}/{start_ms}/{track_id}.mp3`.
- The server ends open connections 5 s after SIGTERM. Before, a restart waited for every open page and would have waited
  forever for a bridge.
- The 20-line script of section 9 was not written: trying a speaker with the finished bridge is the same test.
- **Snapcast** was added as a fifth kind of output (SPEC §5.3), with one stream per playing speaker. ffmpeg instead of mpv
  decodes for it: snapserver reads many seconds in advance when it can, so the bridge has to set the pace anyway. A test
  with a real snapserver 0.31 and two snapclients showed different music at once, groups, takeover and a server restart.
