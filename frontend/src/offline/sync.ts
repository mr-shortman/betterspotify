/** Offline download sync and lifecycle. */
import { useEffect, useRef } from "react";
import { ApiError, api } from "../lib/api";
import { checkConnection, useConnection } from "../lib/connection";
import type { AlbumDetail, Playlist, PlaylistDetail, Track } from "../lib/types";
import {
  clearFiles,
  deleteTrack,
  offlineSupported,
  readState,
  saveCovers,
  savePlaylistCover,
  saveTrack,
  writeState,
  type OfflineSource,
  type OfflineState,
} from "./files";
import { coverId } from "../tracks/coverId";
import { accessTo, currentPlace, hasSongsToMove, moveSongs, storedIds } from "./places";
import {
  missingTracks,
  setOfflineLoading,
  useOffline,
  wantedTracks,
  type OfflineStatus,
} from "./store";

const LOCK_NAME = "bs-offline-sync";
/** As the server allows for `ids`. */
const MAX_IDS = 1000;
/** An import changes the library with every song. */
const LIBRARY_DELAY_MS = 30_000;

let activeRun: Promise<void> | null = null;
let rerunRequested = false;
let waiters: (() => void)[] = [];
let download: AbortController | null = null;
let libraryTimer: ReturnType<typeof setTimeout> | null = null;

function isOfflineError(error: unknown): boolean {
  return error instanceof ApiError && (error.code === "offline" || error.status === 0);
}

function isQuotaError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "QuotaExceededError"
  );
}

function requestPersist(): void {
  try {
    const result = navigator.storage?.persist?.();
    if (result && typeof result.catch === "function") void result.catch(() => undefined);
  } catch {
    // Persistent storage is best effort.
  }
}

async function saveStateSafe(): Promise<void> {
  try {
    const { userId, sources, bytes } = useOffline.getState();
    if (userId === null) return;
    const state: OfflineState = { version: 1, user_id: userId, sources, bytes };
    await writeState(state);
  } catch {
    // A failed state write must not abort the sync; the cache is the source of truth.
  }
}

/** Where the songs lie, and whether they can be reached there. */
async function readPlace(): Promise<void> {
  const place = await currentPlace();
  const folder = place && `${place.parent.name}/${place.folder.name}`;
  useOffline.setState({ folder, access: await accessTo(place) });
}

/** The user chose another place, or gave access to it. */
export async function placeChanged(): Promise<void> {
  await readPlace();
  useOffline.setState({ available: await storedIds() });
  await syncOffline();
}

async function runLoadOffline(userId: number): Promise<void> {
  if (!offlineSupported()) return;
  await readPlace();
  const state = await readState();
  if (state === null) {
    useOffline.setState({
      userId,
      sources: [],
      available: new Set<string>(),
      bytes: {},
      status: "idle",
    });
    return;
  }
  if (state.user_id !== userId) {
    await clearFiles();
    useOffline.setState({
      userId,
      sources: [],
      available: new Set<string>(),
      bytes: {},
      status: "idle",
    });
    return;
  }
  const available = await storedIds();
  const bytes: Record<string, number> = {};
  for (const [id, size] of Object.entries(state.bytes)) {
    if (available.has(id)) bytes[id] = size;
  }
  useOffline.setState({
    userId,
    sources: state.sources,
    available,
    bytes,
    status: "idle",
  });
}

export function loadOffline(userId: number): Promise<void> {
  if (!offlineSupported()) return Promise.resolve();
  const promise = runLoadOffline(userId);
  setOfflineLoading(promise);
  return promise;
}

function updateSource(key: string, update: Partial<Omit<OfflineSource, "key" | "type" | "id">>): void {
  const sources = useOffline
    .getState()
    .sources.map((source) => (source.key === key ? { ...source, ...update } : source));
  useOffline.setState({ sources });
}

function removeSource(key: string): void {
  const sources = useOffline.getState().sources.filter((source) => source.key !== key);
  useOffline.setState({ sources });
}

async function deleteUnwanted(): Promise<void> {
  const wanted = wantedTracks(useOffline.getState().sources);
  for (const id of [...useOffline.getState().available]) {
    if (wanted.has(id)) continue;
    try {
      await deleteTrack(id);
    } catch {
      continue;
    }
    const current = useOffline.getState();
    const available = new Set(current.available);
    available.delete(id);
    const bytes = { ...current.bytes };
    delete bytes[id];
    useOffline.setState({ available, bytes });
  }
}

async function downloadMissing(): Promise<OfflineStatus | null> {
  const failed = new Set<string>();
  let saved = 0;
  while (true) {
    const { sources, available } = useOffline.getState();
    const track = missingTracks(sources, available).find(
      (candidate) => !failed.has(candidate.youtube_id),
    );
    if (!track) break;
    try {
      download = new AbortController();
      const size = await saveTrack(track, download.signal);
      const current = useOffline.getState();
      const nextAvailable = new Set(current.available);
      nextAvailable.add(track.youtube_id);
      const nextBytes = { ...current.bytes, [track.youtube_id]: size };
      useOffline.setState({ available: nextAvailable, bytes: nextBytes });
      saved += 1;
      if (saved % 10 === 0) await saveStateSafe();
    } catch (error) {
      if (isQuotaError(error)) return "full";
      if (error instanceof ApiError) {
        failed.add(track.youtube_id);
        continue;
      }
      await readPlace();
      if (useOffline.getState().access !== "ok") return "paused";
      const online = await checkConnection();
      if (!online) return "paused";
      failed.add(track.youtube_id);
    }
  }
  return null;
}

/** Songs that are here and got another cover since. */
async function saveNewCovers(before: Map<string, Track>): Promise<void> {
  const { sources, available } = useOffline.getState();
  for (const [id, track] of wantedTracks(sources)) {
    const old = before.get(id);
    if (old && available.has(id) && coverId(old) !== coverId(track)) await saveCovers(track);
  }
}

/** Ask the server what a source contains now. */
async function refreshSource(source: OfflineSource): Promise<void> {
  if (source.type === "playlist") {
    const { entries, ...playlist } = await api.getFresh<PlaylistDetail>(`/api/playlists/${source.id}`);
    updateSource(source.key, { name: playlist.name, tracks: entries.map((entry) => entry.track), playlist });
    await savePlaylistCover(playlist);
  } else if (source.type === "album") {
    const { tracks, duration_s: _, ...album } = await api.getFresh<AlbumDetail>(`/api/albums/${source.id}`);
    updateSource(source.key, { name: album.title, tracks, album });
  } else if (source.type === "liked") {
    updateSource(source.key, { tracks: await api.getFresh<Track[]>("/api/likes") });
  }
}

/** All single songs with one request. */
async function refreshSingles(sources: OfflineSource[]): Promise<void> {
  for (let start = 0; start < sources.length; start += MAX_IDS) {
    const part = sources.slice(start, start + MAX_IDS);
    const page = await api.getFresh<{ items: Track[] }>(`/api/tracks?ids=${part.map(({ id }) => id).join(",")}`);
    const tracks = new Map(page.items.map((track) => [track.id, track]));
    for (const { key, id } of part) {
      const track = tracks.get(id ?? -1);
      // Deleted, or somebody made it private.
      if (track === undefined) removeSource(key);
      else updateSource(key, { name: track.title, tracks: [track] });
    }
  }
}

/** Needs no network, so it also runs in the offline mode. False when the new place is full. */
async function moveToPlace(): Promise<boolean> {
  if (!(await hasSongsToMove())) return true;
  useOffline.setState({ status: "moving" });
  try {
    await moveSongs();
  } catch (error) {
    if (isQuotaError(error)) return false;
    // The rest is still where it was; the next sync goes on.
  }
  return true;
}

async function runOnce(): Promise<void> {
  if (useOffline.getState().userId === null) return;
  const { access } = useOffline.getState();
  await readPlace();
  // The drive was connected or removed.
  if (useOffline.getState().access !== access) useOffline.setState({ available: await storedIds() });
  if (!(await moveToPlace())) {
    useOffline.setState({ status: "full" });
    return;
  }
  if (useConnection.getState().offlineMode) {
    const { sources, available } = useOffline.getState();
    useOffline.setState({ status: missingTracks(sources, available).length > 0 ? "paused" : "idle" });
    return;
  }
  useOffline.setState({ status: "syncing" });
  let stopped: OfflineStatus | null = null;
  try {
    const { sources } = useOffline.getState();
    const before = wantedTracks(sources);
    const singles = sources.filter((source) => source.type === "track");
    const lists = sources.filter((source) => source.type !== "track");
    const refreshes = lists.map((source) => ({ key: source.key, run: () => refreshSource(source) }));
    if (singles.length > 0) refreshes.push({ key: "", run: () => refreshSingles(singles) });
    for (const { key, run } of refreshes) {
      if (key !== "" && !useOffline.getState().sources.some((source) => source.key === key)) continue;
      try {
        await run();
      } catch (error) {
        if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
          removeSource(key);
          continue;
        }
        if (isOfflineError(error)) {
          stopped = "paused";
          break;
        }
        // Other errors keep the old tracks.
      }
    }
    if (stopped === null) {
      try {
        await api.getFresh<Playlist[]>("/api/playlists?scope=library");
      } catch {
        // Only warms the service worker cache.
      }
      await deleteUnwanted();
      await saveNewCovers(before);
      stopped = useOffline.getState().access === "ok" ? await downloadMissing() : "paused";
    }
    await saveStateSafe();
  } finally {
    useOffline.setState({ status: stopped ?? "idle" });
  }
}

async function runWithLock(): Promise<void> {
  if (useOffline.getState().userId === null) return;
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks && typeof locks.request === "function") {
    await locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      await runOnce();
    });
  } else {
    await runOnce();
  }
}

export function syncOffline(): Promise<void> {
  if (!offlineSupported()) return Promise.resolve();
  if (useOffline.getState().userId === null) return Promise.resolve();
  if (activeRun) {
    rerunRequested = true;
    return new Promise<void>((resolve) => {
      waiters.push(resolve);
    });
  }
  const run = (async () => {
    try {
      do {
        rerunRequested = false;
        await runWithLock();
      } while (rerunRequested);
    } finally {
      activeRun = null;
      const pending = waiters;
      waiters = [];
      for (const resolve of pending) resolve();
    }
  })();
  activeRun = run;
  return run;
}

/** Songs were edited, replaced or deleted, or an album got another one. */
export function syncAfterLibraryChange(): void {
  if (libraryTimer !== null || useOffline.getState().sources.length === 0) return;
  libraryTimer = setTimeout(() => {
    libraryTimer = null;
    void syncOffline();
  }, LIBRARY_DELAY_MS);
}

/** The offline mode is on: no byte more. The next sync begins the current song again. */
export function stopDownloads(): void {
  download?.abort();
}

export async function enableSource(source: OfflineSource): Promise<void> {
  if (!offlineSupported()) return;
  const current = useOffline.getState();
  const exists = current.sources.some((candidate) => candidate.key === source.key);
  const sources = exists
    ? current.sources.map((candidate) => (candidate.key === source.key ? source : candidate))
    : [...current.sources, source];
  useOffline.setState({ sources });
  await saveStateSafe();
  requestPersist();
  await syncOffline();
}

export async function disableSource(key: string): Promise<void> {
  if (!offlineSupported()) return;
  const sources = useOffline.getState().sources.filter((source) => source.key !== key);
  useOffline.setState({ sources });
  await saveStateSafe();
  await syncOffline();
}

export async function clearOffline(): Promise<void> {
  if (!offlineSupported()) return;
  await clearFiles();
  useOffline.setState({
    sources: [],
    available: new Set<string>(),
    bytes: {},
    status: "idle",
  });
}

export function useOfflineSync(userId: number | null): void {
  const online = useConnection((state) => state.online);
  const wasOnline = useRef(online);

  useEffect(() => {
    if (userId === null) return;
    let cancelled = false;
    void (async () => {
      await loadOffline(userId);
      if (!cancelled) void syncOffline();
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    if (!wasOnline.current && online && userId !== null) void syncOffline();
    wasOnline.current = online;
  }, [online, userId]);

  useEffect(() => {
    function onVisibilityChange(): void {
      if (document.visibilityState === "visible" && userId !== null) void syncOffline();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [userId]);
}
