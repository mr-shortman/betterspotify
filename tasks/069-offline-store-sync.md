# 069 Offline downloads: files, store and sync

Status: done
Depends on: 065, 068
Milestone: M5

## Goal

A module that keeps the chosen playlists and Liked songs as files on the device: it downloads missing tracks, deletes unneeded
ones and survives restarts, a lost connection and a full device. No UI and no playback yet.

## Background

- SPEC §5.1. All files are in Cache Storage. Cache names: `bs-offline-audio` and `bs-covers` (as in `pwaCaching.ts`, task 068), and
  `bs-offline-meta` for the state. The page writes to them directly; the service worker only reads the audio.
- `offline/files.ts`:
  - `offlineAudioUrl(youtubeId): string` → `/offline/audio/{youtubeId}.m4a` (exists only in the cache)
  - `offlineSupported(): boolean` → `"caches" in globalThis && "serviceWorker" in navigator`
  - `storedIds(): Promise<Set<string>>` from the keys of the audio cache
  - `saveTrack(track): Promise<number>`: `fetch(trackUrl(track), { credentials: "same-origin", cache: "no-store" })`; not ok →
    throw `ApiError(response.status, "unknown_error", …)`; `cache.put(offlineAudioUrl(id), new Response(response.body, {
    headers: { "Content-Type": "audio/mp4", "Content-Length": … } }))` (streamed, not read into memory). With `has_cover`
    also put `/api/covers/{id}?size=120` and `?size=600` into `bs-covers`; a cover that fails is ignored. Returns the byte
    size from `Content-Length` (0 when missing).
  - `deleteTrack(youtubeId)`, `readState(): Promise<OfflineState | null>`, `writeState(state)` (JSON under
    `/offline/state.json` in `bs-offline-meta`; unreadable JSON → null), `clearFiles()` (deletes the audio and the meta cache)
- Types: `OfflineSource = { key: string; type: "playlist" | "liked"; id: number | null; name: string; tracks: Track[] }` with key
  `playlist:{id}` or `liked` (name `""` for liked, the UI translates it);
  `OfflineState = { version: 1; user_id: number; sources: OfflineSource[]; bytes: Record<string, number> }`.
- `offline/store.ts`: `useOffline` (Zustand): `userId: number | null`, `sources`, `available: ReadonlySet<string>` (YouTube ids whose
  file is on the device), `bytes`, `status: "idle" | "syncing" | "paused" | "full"`; pure helpers `wantedTracks(sources):
  Map<string, Track>` (ready tracks of all sources by YouTube id) and `missingTracks(sources, available): Track[]`.
- `offline/sync.ts`:
  - `loadOffline(userId)`: read the state. No state → empty. `user_id` differs → `clearFiles()`, empty. Else fill the store;
    `available` = `storedIds()` (the cache is the truth, the system may have deleted files); drop `bytes` of missing files.
  - `enableSource(source)`: add it (or replace the one with the same key), save, `navigator.storage?.persist?.()` (result and
    errors ignored), `syncOffline()`. `disableSource(key)`: remove, save, `syncOffline()`. `clearOffline()`: remove
    all sources and files.
  - `syncOffline(): Promise<void>`: only one run at a time; a call during a run makes the run start over once at its end.
    Return at once without support or without a loaded user. Steps:
    1. Refresh every source: `GET /api/playlists/{id}` (name, tracks of the entries) or `GET /api/likes`. `ApiError` 403/404 →
       remove the source. `offline` → status `paused`, stop. Other errors → keep the old tracks.
    2. `GET /api/playlists?scope=library` once, so the service worker has the library list (errors ignored).
    3. Delete stored files that no source wants any more.
    4. While there is a missing track that did not fail in this run: `saveTrack`; add it to `available` and `bytes`. Read the
       missing tracks from the store in every round, so a source removed meanwhile stops its downloads.
       `QuotaExceededError` (by `error.name`) → status `full`, stop. `fetch` threw → `checkConnection()`; offline →
       status `paused`, stop; else mark as failed for this run. `ApiError` → mark as failed for this run.
    5. Save the state after every 10th file and at the end; status `idle` when it was not stopped.
  - With `navigator.locks` run it inside `navigator.locks.request("bs-offline-sync", { ifAvailable: true }, …)` and do nothing
    when another tab holds the lock.
  - `useOfflineSync(userId: number | null)`: `loadOffline` + `syncOffline` when the user is known; `syncOffline` on offline →
    online and when the page becomes visible. Used in `AppLayout`.
- jsdom has no Cache Storage: `src/test/fakeCaches.ts` (new) with a small in-memory `caches` (`open`, `delete`; `put`, `match`,
  `delete`, `keys` per cache; keys are URL strings, `keys()` returns `Request`-like objects with an absolute `url`), and
  `installFakeCaches()` that stubs `caches` and `navigator.serviceWorker`.

## Files

- New: `frontend/src/offline/files.ts`, `frontend/src/offline/store.ts`, `frontend/src/offline/sync.ts`,
  `frontend/src/offline/offline.test.ts`, `frontend/src/test/fakeCaches.ts`
- `frontend/src/layout/AppLayout.tsx`: `useOfflineSync(me.data?.id ?? null)`

## Acceptance criteria

- [x] `enableSource` for a playlist with tracks A (ready), B (ready), C (pending) → the audio cache has A and B, `available` =
      {A, B}, `bytes` from `Content-Length`, their covers are in `bs-covers`, `persist()` was called
- [x] A track in two sources is downloaded once; removing one source keeps its file, removing the other deletes it
- [x] The next sync downloads a track added to the playlist on the server and deletes a removed one
- [x] The server answers 404 for the playlist → the source and its files are gone; 500 → everything stays
- [x] The second of three downloads throws and `/api/health` fails → status `paused`, the first file stays; back online the
      other two are downloaded and the first is not fetched again
- [x] `cache.put` throws `QuotaExceededError` → status `full`, no further download in this run
- [x] A track whose stream answers 404 does not block the others and does not loop
- [x] `loadOffline` with a file missing in the cache → not in `available`, downloaded again by the next sync
- [x] `loadOffline` with another user id → all files and sources deleted
- [x] Two parallel `syncOffline()` calls never download a file twice
- [x] Without `caches` nothing happens and nothing throws
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No UI (task 071), no change to the player (task 070).
- No IndexedDB and no new dependency; no `localStorage` for tracks (too small).
- No parallel downloads.

## Report

### Changed files

- `frontend/src/offline/files.ts`: new Cache Storage helpers for audio, covers and state, plus the offline source/state types.
- `frontend/src/offline/store.ts`: new Zustand offline store with `wantedTracks` and `missingTracks`.
- `frontend/src/offline/sync.ts`: new load/enable/disable/clear/sync logic, lock and concurrency handling, and `useOfflineSync`.
- `frontend/src/test/fakeCaches.ts`: new in-memory Cache Storage stub with `installFakeCaches()` for caches and `navigator.serviceWorker`.
- `frontend/src/offline/offline.test.ts`: new tests covering files, store helpers, sync, error handling, quota, offline pauses, cache truth, user switching, parallel runs and missing support.
- `frontend/src/layout/AppLayout.tsx`: calls `useOfflineSync(me.data?.id ?? null)`.

### Checks

- `scripts/check.sh`: green; backend 555 passed (1 deselected), frontend 352 passed, typecheck and build green.

### Acceptance criteria

- All acceptance criteria met and checked off above.

### Deviations and open questions

- None.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 352 passed, typecheck and build green

No findings. All acceptance criteria are met and covered by tests in `frontend/src/offline/offline.test.ts`; cache names, state shape, error handling, lock/rerun behavior and the AppLayout hook match SPEC §5.1.
