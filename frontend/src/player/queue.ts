import type { RepeatMode, Track } from "../lib/types";

export function readyOnly(tracks: Track[]): Track[] {
  return tracks.filter((track) => track.status === "ready");
}

export function nextIndex(length: number, index: number, repeat: RepeatMode): number | null {
  if (length <= 0) return null;
  if (index + 1 < length) return index + 1;
  if (repeat === "all") return 0;
  return null;
}

export function insertAfter<T>(list: T[], index: number, items: T[]): T[] {
  const at = Math.max(0, index + 1);
  return [...list.slice(0, at), ...items, ...list.slice(at)];
}

export function streamUrl(trackId: number): string {
  return `/api/tracks/${trackId}/stream`;
}
