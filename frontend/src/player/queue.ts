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

/** Fisher–Yates over everything after `index`; the head stays in place. `index < 0` shuffles the whole list. */
export function shuffleRest<T>(list: T[], index: number, random: () => number = Math.random): T[] {
  if (list.length <= 1) return [...list];
  const split = Math.min(Math.max(index, -1), list.length - 1);
  const rest = list.slice(split + 1);
  for (let i = rest.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const a = rest[i];
    const b = rest[j];
    if (a === undefined || b === undefined) continue;
    rest[i] = b;
    rest[j] = a;
  }
  return [...list.slice(0, split + 1), ...rest];
}

/** The server keeps at most this many tracks per queue (SPEC appendix B). */
export const MAX_QUEUE = 1000;
const KEEP_BEFORE = 100;

/** A queue that is too long keeps up to 100 tracks before the current one and what fits after it. */
export function limitQueue<T>(list: T[], index: number): { queue: T[]; index: number } {
  if (list.length <= MAX_QUEUE) return { queue: list, index };
  const from = Math.max(0, index - KEEP_BEFORE);
  return { queue: list.slice(from, from + MAX_QUEUE), index: index - from };
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list];
  const item = next.splice(from, 1)[0];
  if (item === undefined) return list;
  next.splice(to, 0, item);
  return next;
}

export function streamUrl(trackId: number): string {
  return `/api/tracks/${trackId}/stream`;
}

export function trackUrl(track: Track): string {
  return `${streamUrl(track.id)}?v=${encodeURIComponent(track.youtube_id)}`;
}
