/** Offline downloads: in Cache Storage, in the Android app in its own files. */
import { ApiError } from "../lib/api";
import type { Album, Playlist, Track } from "../lib/types";
import { nativeApp } from "../native/app";
import { trackUrl } from "../player/queue";
import { readApp } from "./nativeFiles";

export const AUDIO_CACHE = "bs-offline-audio";
export const COVERS_CACHE = "bs-covers";
export const META_CACHE = "bs-offline-meta";
export const STATE_PATH = "/offline/state.json";

/** Something the user downloads as a whole; its tracks are what the server said last. */
export interface OfflineSource {
  /** `liked` or `{type}:{id}`. */
  key: string;
  type: "playlist" | "liked" | "album" | "track";
  id: number | null;
  name: string;
  tracks: Track[];
  /** What the pages show of it without a connection; missing until the first sync. */
  playlist?: Playlist;
  album?: Album;
}

export function trackSource(track: Track): OfflineSource {
  return { key: `track:${track.id}`, type: "track", id: track.id, name: track.title, tracks: [track] };
}

export interface OfflineState {
  version: 1;
  user_id: number;
  sources: OfflineSource[];
  bytes: Record<string, number>;
}

export function offlineAudioUrl(youtubeId: string): string {
  return `/offline/audio/${youtubeId}.m4a`;
}

export function offlineSupported(): boolean {
  if (nativeApp !== null) return true;
  return (
    "caches" in globalThis &&
    globalThis.caches != null &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator
  );
}

function hasCaches(): boolean {
  return "caches" in globalThis && globalThis.caches != null;
}

function audioIdFromKey(url: string): string | null {
  let pathname: string;
  try {
    pathname = new URL(url, globalThis.location?.href ?? "http://localhost/").pathname;
  } catch {
    pathname = url;
  }
  const match = /^\/offline\/audio\/(.+)\.m4a$/.exec(pathname);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export async function storedIds(): Promise<Set<string>> {
  if (nativeApp !== null) return new Set(Object.keys((await readApp(nativeApp)).stored));
  if (!hasCaches()) return new Set();
  const cache = await caches.open(AUDIO_CACHE);
  const keys = await cache.keys();
  const ids = new Set<string>();
  for (const key of keys) {
    const id = audioIdFromKey(key.url);
    if (id !== null) ids.add(id);
  }
  return ids;
}

function coverUrl(youtubeId: string, size: 120 | 600): string {
  return `/api/covers/${youtubeId}?size=${size}`;
}

/** A cover that is on this device, without asking the server. */
export async function storedCover(youtubeId: string): Promise<Blob | null> {
  try {
    if (!hasCaches()) return null;
    const cache = await caches.open(COVERS_CACHE);
    const response = await cache.match(coverUrl(youtubeId, 600));
    return response ? await response.blob() : null;
  } catch {
    return null;
  }
}

async function saveCover(url: string, signal?: AbortSignal): Promise<void> {
  try {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal });
    if (!response.ok) return;
    const cache = await caches.open(COVERS_CACHE);
    await cache.put(url, response);
  } catch {
    // Covers are optional; a failed cover never fails the track download.
  }
}

/** The picture a user gave a playlist (`playlists/PlaylistCover.tsx`). */
export async function savePlaylistCover({ id, has_custom_cover: custom, updated_at: version }: Playlist): Promise<void> {
  if (!custom || !hasCaches()) return;
  const url = `/api/playlists/${id}/cover?v=${version}`;
  const cache = await caches.open(COVERS_CACHE);
  if ((await cache.match(url)) === undefined) await saveCover(url);
}

export async function saveTrack(track: Track, signal?: AbortSignal): Promise<number> {
  if (!hasCaches()) return 0;
  const response = await fetch(trackUrl(track), {
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new ApiError(
      response.status,
      "unknown_error",
      response.statusText || `Download failed with status ${response.status}`,
    );
  }
  const header = response.headers.get("Content-Length");
  const parsed = header === null ? 0 : Number.parseInt(header, 10);
  const size = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;

  const audioCache = await caches.open(AUDIO_CACHE);
  await audioCache.put(
    offlineAudioUrl(track.youtube_id),
    new Response(response.body, {
      headers: {
        "Content-Type": "audio/mp4",
        "Content-Length": String(size),
      },
    }),
  );

  if (track.has_cover) {
    await saveCover(coverUrl(track.youtube_id, 120), signal);
    await saveCover(coverUrl(track.youtube_id, 600), signal);
  }
  return size;
}

export async function deleteTrack(youtubeId: string): Promise<void> {
  if (nativeApp !== null) {
    await nativeApp.request("offline_delete", { youtubeId });
    return;
  }
  if (!hasCaches()) return;
  const cache = await caches.open(AUDIO_CACHE);
  await cache.delete(offlineAudioUrl(youtubeId));
}

export async function readState(): Promise<OfflineState | null> {
  try {
    if (nativeApp !== null) {
      const { state, stored } = await readApp(nativeApp);
      const parsed = state === null ? null : parseState(JSON.parse(state));
      // The app may have downloaded more since the page wrote its state.
      return parsed && { ...parsed, bytes: stored };
    }
    if (!hasCaches()) return null;
    const cache = await caches.open(META_CACHE);
    const response = await cache.match(STATE_PATH);
    return response ? parseState(await response.json()) : null;
  } catch {
    return null;
  }
}

function parseState(parsed: unknown): OfflineState | null {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const state = parsed as Partial<OfflineState>;
  if (typeof state.user_id !== "number" || !Array.isArray(state.sources)) return null;
  const bytes =
    state.bytes !== null &&
    typeof state.bytes === "object" &&
    !Array.isArray(state.bytes)
      ? (state.bytes as Record<string, number>)
      : {};
  return {
    version: 1,
    user_id: state.user_id,
    sources: state.sources as OfflineSource[],
    bytes,
  };
}

export async function writeState(state: OfflineState): Promise<void> {
  if (nativeApp !== null) {
    await nativeApp.request("offline_write", { state: JSON.stringify(state) });
    return;
  }
  if (!hasCaches()) return;
  const cache = await caches.open(META_CACHE);
  await cache.put(
    STATE_PATH,
    new Response(JSON.stringify(state), {
      headers: { "Content-Type": "application/json" },
    }),
  );
}

/** Free space in bytes, null when nobody knows. */
export async function freeSpace(): Promise<number | null> {
  try {
    if (nativeApp !== null) return (await readApp(nativeApp)).freeBytes;
    if (typeof navigator.storage?.estimate !== "function") return null;
    const { quota, usage } = await navigator.storage.estimate();
    return typeof quota === "number" && typeof usage === "number" ? Math.max(0, quota - usage) : null;
  } catch {
    return null;
  }
}

export async function clearFiles(): Promise<void> {
  if (hasCaches()) await caches.delete(COVERS_CACHE);
  if (nativeApp !== null) {
    await nativeApp.request("offline_clear", {});
    return;
  }
  if (!hasCaches()) return;
  await caches.delete(AUDIO_CACHE);
  await caches.delete(META_CACHE);
}
