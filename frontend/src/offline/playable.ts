/** Offline-aware playback helpers. */
import { useConnection } from "../lib/connection";
import type { RepeatMode, Track } from "../lib/types";
import { nextIndex, trackUrl } from "../player/queue";
import { offlineAudioUrl } from "./places";
import { useOffline } from "./store";

/** Local file when downloaded, otherwise the stream URL. */
export function sourceUrl(track: Track, lossless = false): string {
  if (useOffline.getState().available.has(track.youtube_id)) {
    return offlineAudioUrl(track.youtube_id);
  }
  return trackUrl(track, lossless);
}

/** Ready and either online or downloaded on this device. */
export function isPlayable(track: Track): boolean {
  if (track.status !== "ready") return false;
  return useConnection.getState().online || useOffline.getState().available.has(track.youtube_id);
}

export function usePlayable(track: Track): boolean {
  const online = useConnection((state) => state.online);
  const available = useOffline((state) => state.available.has(track.youtube_id));
  return track.status === "ready" && (online || available);
}

/** Downloaded tracks from the stored sources, in the order of `ids`. */
export function offlineTracks(ids: number[]): Track[] {
  const { sources, available } = useOffline.getState();
  const byId = new Map<number, Track>();
  for (const source of sources) {
    for (const track of source.tracks) {
      if (!byId.has(track.id)) byId.set(track.id, track);
    }
  }
  const tracks: Track[] = [];
  for (const id of ids) {
    const track = byId.get(id);
    if (track && available.has(track.youtube_id)) tracks.push(track);
  }
  return tracks;
}

/** First index whose track is playable, or null when none is. */
export function firstPlayable(state: {
  queue: Track[];
  index: number;
  repeat: RepeatMode;
}): number | null {
  for (let position = 0; position < state.queue.length; position += 1) {
    const track = state.queue[position];
    if (track && isPlayable(track)) return position;
  }
  return null;
}

/** The entry before, skipping tracks that are not downloaded while offline; null at the beginning. */
export function previousPlayable({ queue, index }: { queue: Track[]; index: number }): number | null {
  for (let position = index - 1; position >= 0; position -= 1) {
    const track = queue[position];
    if (useConnection.getState().online || (track && isPlayable(track))) return position;
  }
  return null;
}

/** Next index, skipping tracks that are not downloaded while offline. */
export function nextPlayable(state: {
  queue: Track[];
  index: number;
  repeat: RepeatMode;
}): number | null {
  const base = nextIndex(state.queue.length, state.index, state.repeat);
  if (useConnection.getState().online || base === null) return base;
  const length = state.queue.length;
  let position = base;
  for (let step = 0; step < length; step += 1) {
    const track = state.queue[position];
    if (track && isPlayable(track)) return position;
    const following = nextIndex(length, position, state.repeat);
    if (following === null) break;
    position = following;
  }
  return base;
}
