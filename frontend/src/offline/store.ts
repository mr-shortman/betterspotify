/** Offline downloads state and pure selectors (SPEC §5.1). */
import { create } from "zustand";
import type { Track } from "../lib/types";
import type { OfflineSource } from "./files";

export type OfflineStatus = "idle" | "syncing" | "paused" | "full";

export interface OfflineStoreState {
  userId: number | null;
  sources: OfflineSource[];
  available: ReadonlySet<string>;
  bytes: Record<string, number>;
  status: OfflineStatus;
  markMissing: (youtubeId: string) => void;
}

export const useOffline = create<OfflineStoreState>()((set) => ({
  userId: null,
  sources: [],
  available: new Set<string>(),
  bytes: {},
  status: "idle",
  markMissing: (youtubeId) =>
    set((state) => {
      const available = new Set(state.available);
      available.delete(youtubeId);
      const bytes = { ...state.bytes };
      delete bytes[youtubeId];
      return { available, bytes };
    }),
}));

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
