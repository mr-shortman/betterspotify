/** Offline downloads state and pure selectors. */
import { create } from "zustand";
import type { Track } from "../lib/types";
import type { OfflineSource } from "./files";
import type { PlaceAccess } from "./places";

export type OfflineStatus = "idle" | "syncing" | "moving" | "paused" | "full";

export interface OfflineStoreState {
  userId: number | null;
  sources: OfflineSource[];
  available: ReadonlySet<string>;
  bytes: Record<string, number>;
  status: OfflineStatus;
  /** The folder the songs lie in, null for the storage of the browser. */
  folder: string | null;
  access: PlaceAccess;
  markMissing: (youtubeId: string) => void;
}

export const useOffline = create<OfflineStoreState>()((set) => ({
  userId: null,
  sources: [],
  available: new Set<string>(),
  bytes: {},
  status: "idle",
  folder: null,
  access: "ok",
  markMissing: (youtubeId) =>
    set((state) => {
      const available = new Set(state.available);
      available.delete(youtubeId);
      const bytes = { ...state.bytes };
      delete bytes[youtubeId];
      return { available, bytes };
    }),
}));

let loaded: Promise<void> = Promise.resolve();

/** `sync.ts` reads the state of the device; whoever needs it waits for the end of that. */
export function setOfflineLoading(loading: Promise<void>): void {
  loaded = loading.catch(() => undefined);
}

/** Resolves once the current load has finished; at once when there is none. */
export function waitForOffline(): Promise<void> {
  return loaded;
}

/** How much of what a source wants is here. */
export function progressOf(
  source: Pick<OfflineSource, "tracks">,
  available: ReadonlySet<string>,
): { done: number; total: number } {
  const ready = source.tracks.filter((track) => track.status === "ready");
  return { done: ready.filter((track) => available.has(track.youtube_id)).length, total: ready.length };
}

/** Ready tracks of all sources by YouTube id. */
export function wantedTracks(sources: OfflineSource[]): Map<string, Track> {
  const wanted = new Map<string, Track>();
  for (const source of sources) {
    for (const track of source.tracks) {
      if (track.status === "ready") wanted.set(track.youtube_id, track);
    }
  }
  return wanted;
}

export function missingTracks(
  sources: OfflineSource[],
  available: ReadonlySet<string>,
): Track[] {
  const missing: Track[] = [];
  for (const track of wantedTracks(sources).values()) {
    if (!available.has(track.youtube_id)) missing.push(track);
  }
  return missing;
}
