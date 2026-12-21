# 064 Connection state: wait for the server instead of skipping through the queue

Status: open
Depends on: 063
Milestone: M5

## Goal

When the connection drops, the player stays on its track, shows "Waiting for connection…" and continues at the same position
once the server answers. A broken track is still skipped, but never more than 3 in a row. The app shows a banner while the
server is not reachable.

## Background

- SPEC §5 "Connection loss", §6.1 (banner). Today every audio `error` calls `next()`, so without a network the player races
  through the whole queue (endlessly with repeat all).
- `navigator.onLine` is not enough: with Wi-Fi on and Tailscale off it is true. The truth is a probe of `GET /api/health`.
- `lib/connection.ts` (new), uses `fetch` directly, not `api` (which imports this module):
  - `PROBE_TIMEOUT_MS = 5000`, `PROBE_INTERVAL_MS = 5000`
  - `useConnection = create<{ online: boolean }>()(() => ({ online: true }))`
  - `checkConnection(): Promise<boolean>`: `fetch("/api/health", { cache: "no-store", signal })`, aborted with
    `AbortController` + `setTimeout` after the timeout; `response.ok` → online, anything else (other status, network error,
    timeout) → offline; writes the store and returns the result. It never rejects. While a probe runs, further calls return
    the same promise.
  - `useConnectionMonitor(): void`: window `offline` event → `online: false` at once; window `online` event and
    `visibilitychange` to visible → `checkConnection()`; while offline a probe every `PROBE_INTERVAL_MS`. Cleans up on
    unmount.
- `lib/api.ts`: when `fetch` itself throws → `void checkConnection()` and throw
  `new ApiError(0, "offline", "Server not reachable")`. New client-only text `offline` in `errors.ts`, directly after
  `rate_limited`: EN "No connection to the server." / DE "Keine Verbindung zum Server."
- `useServerEvents` `onError` also calls `void checkConnection()` (the event stream is always open, so it notices first).
- Engine (all state is per engine instance unless noted; `waitingForNetwork: boolean`, default false, is a new field of
  `PlayerStoreState`):
  - `error` on `current`: set `needsReload = true`; if the store is not playing, stop here. Else
    `checkConnection().then(online => …)`; ignore the result when the engine was stopped or the track changed meanwhile.
    - offline → `waitingForNetwork: true`; keep index, position and `isPlaying`.
    - online → `errorCount += 1`; at 3 → `pause()` and `errorCount = 0`; else `next()`.
  - `errorCount` goes back to 0 on a `timeupdate` with `currentTime > 0`.
  - `waiting` event on `current` → `void checkConnection()`.
  - Subscribe to `useConnection`: on offline → online, if playing and (`needsReload` or `current.readyState < 3`) →
    `reload()`.
  - `startPlay()` with `needsReload` true → `reload()` first (user presses play again).
  - `reload()`: `resumeAtMs = positionMs` of the store, `needsReload = false`, `waitingForNetwork: false`, set `current.src`
    to the current URL again, then `current.play()` if playing. While `resumeAtMs !== null`, `timeupdate` does not write the
    position (it would write 0); `loadedmetadata` sets `current.currentTime = resumeAtMs / 1000` and clears it. A seek
    request while `resumeAtMs !== null` changes `resumeAtMs`.
  - A track change clears `needsReload`, `resumeAtMs` and `waitingForNetwork`, not `errorCount`.
- While waiting in the background iOS may suspend the app; then playback continues when the user opens the app or presses
  play on the lock screen. Nothing to do about that.
- UI:
  - `player/WaitingHint.tsx` (new): text EN "Waiting for connection…" / DE "Warte auf Verbindung…" in `text-xs text-accent`
    when `waitingForNetwork`, else null. Rendered below the artist in `MiniPlayer`, `FullscreenPlayer` and `PlayerBar`.
  - `layout/OfflineBanner.tsx` (new): `role="status"`, slim bar with the `WifiOff` icon and the `offline` text above, only while
    offline. In `AppLayout` directly below `MobileTopBar`; `AppLayout` calls `useConnectionMonitor()`.

## Files

- New: `frontend/src/lib/connection.ts`, `frontend/src/lib/connection.test.ts`, `frontend/src/player/WaitingHint.tsx`,
  `frontend/src/layout/OfflineBanner.tsx`
- `frontend/src/lib/api.ts`, `frontend/src/i18n/errors.ts`, `frontend/src/events/useServerEvents.ts`,
  `frontend/src/player/engine.ts`, `frontend/src/player/store.ts`, `frontend/src/player/MiniPlayer.tsx`,
  `frontend/src/player/FullscreenPlayer.tsx`, `frontend/src/player/PlayerBar.tsx`, `frontend/src/layout/AppLayout.tsx`
- `frontend/src/player/engine.test.ts`: new cases (`readyState` in `FakeAudio`). The existing test "moves to the next track on
  ended and error events" expects the skip synchronously; adapt only its error part (mock a healthy `/api/health`, await the
  probe), the expected index stays.
- `frontend/src/layout/layout.test.tsx`: banner case

## Acceptance criteria

- [ ] `checkConnection()`: 200 → true; 502, a rejected `fetch` and a probe that hangs for 5 s → false; two calls at the same
      time make one request
- [ ] Monitor: `offline` event → offline at once; while offline it probes every 5 s and goes back online with the first 200
- [ ] `api.get` with a rejected `fetch` throws `ApiError` with code `offline`; `errorMessage` returns the EN and DE text
- [ ] Engine, server not reachable, queue of 3, position 42000: `error` → index stays 0, `isPlaying` stays true,
      `waitingForNetwork` true. Then online → `src` is set again, `play()` is called, a `timeupdate` with `currentTime` 0
      before `loadedmetadata` does not change `positionMs`, after `loadedmetadata` `currentTime` is 42
- [ ] The same with repeat all: no track change
- [ ] Engine, server reachable: 5 broken tracks → stops at the third error with `isPlaying` false; one `timeupdate` with
      progress in between resets the count
- [ ] `error` while paused: no track change; the next `play()` sets `src` again
- [ ] `next()` while waiting clears `waitingForNetwork`
- [ ] Mini player and full-screen player show the waiting text in EN and DE; the banner shows only while offline
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not use `navigator.onLine` to decide that the server is reachable.
- No service worker or cache changes (task 068).
- Do not retry with a growing backoff; the fixed interval is enough.

## Report

(written by the implementer)

## Review

(written by the reviewer)
