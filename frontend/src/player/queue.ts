import type { ContextType, PartyAddedBy, RepeatMode, Track } from "../lib/types";

/**
 * The queue is one list in the order it plays. `queued` marks the tracks the user put there; the others come from the
 * context (playlist, album, …). What is queued and has not played yet always stands right after the current track.
 */
export interface QueueTrack extends Track {
  queued?: boolean;
  /** Only in a party: the entry of its queue, and who added it. */
  entry?: { id: number; addedBy: PartyAddedBy | null };
}

export function withQueued(track: QueueTrack, queued: boolean): QueueTrack {
  return (track.queued ?? false) === queued ? track : { ...track, queued };
}

export function queuedPositions(queue: QueueTrack[]): number[] {
  return queue.flatMap((track, position) => (track.queued ? [position] : []));
}

export function contextOnly(queue: QueueTrack[]): QueueTrack[] {
  return queue.filter((track) => !track.queued);
}

/** The position after the queued tracks that come next. */
export function queuedEnd(queue: QueueTrack[], index: number): number {
  let end = index + 1;
  while (queue[end]?.queued) end += 1;
  return end;
}

/**
 * Where the context stands in its original order; -1 when nothing of it has played. Suggestions of the smart shuffle have
 * no place in it.
 */
export function contextPosition(queue: QueueTrack[], index: number, original: Track[]): number {
  const own = new Set(original.map((track) => track.id));
  const played = queue.slice(0, index + 1).findLast((track) => !track.queued && own.has(track.id));
  return original.findIndex((track) => track.id === played?.id);
}

/** Off, on, or with songs of the library that go with the list: these are added by the server. */
export type ShuffleMode = "off" | "on" | "smart";

/** An album or an artist is complete as it is. */
function takesSuggestions(type: ContextType | null): boolean {
  return type === "playlist" || type === "liked";
}

/** What the shuffle button shows for a list of this type. */
export function shuffleMode(
  { shuffle, smartShuffle }: { shuffle: boolean; smartShuffle: boolean },
  type: ContextType | null,
): ShuffleMode {
  if (!shuffle) return "off";
  return smartShuffle && takesSuggestions(type) ? "smart" : "on";
}

/** What the shuffle button switches to. */
export function nextShuffle(mode: ShuffleMode, type: ContextType | null): ShuffleMode {
  if (mode === "off") return "on";
  return mode === "on" && takesSuggestions(type) ? "smart" : "off";
}

/** Ids of the tracks the smart shuffle added: neither queued nor part of the list. */
export function suggestedIds(
  queue: QueueTrack[],
  original: Track[] | null,
  smartShuffle: boolean,
): ReadonlySet<number> {
  if (!smartShuffle || original === null) return new Set();
  const own = new Set(original.map((track) => track.id));
  return new Set(queue.filter((track) => !track.queued && !own.has(track.id)).map((track) => track.id));
}

/**
 * The queue goes round and `next` is the next entry. What was queued has played and is dropped, unless there is nothing
 * else.
 */
export function beginAgain(
  { queue, index }: { queue: QueueTrack[]; index: number },
  next: number,
): { index: number; queue?: QueueTrack[] } {
  const dropped = queuedPositions(queue).filter((position) => position !== next);
  if (next >= index || dropped.length === 0 || queue.every((track) => track.queued)) return { index: next };
  return {
    queue: queue.filter((track, position) => !track.queued || position === next),
    index: next - dropped.filter((position) => position < next).length,
  };
}

export function readyOnly(tracks: Track[]): Track[] {
  return tracks.filter((track) => track.status === "ready");
}

/** What the repeat button switches to. */
export function nextRepeat(repeat: RepeatMode): RepeatMode {
  return repeat === "off" ? "all" : repeat === "all" ? "one" : "off";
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

/** The server keeps at most this many tracks per queue. */
export const MAX_QUEUE = 1000;

/**
 * A context that starts shuffled: the track at `start` and then all others in any order, at most `room` tracks.
 * `original` has the same tracks in the order of the context.
 */
export function shuffledContext<T>(tracks: T[], start: number, room: number): { queue: T[]; original: T[] } {
  const others = shuffleRest([...tracks.keys()].filter((position) => position !== start), -1);
  const order = tracks.length > 0 ? [start, ...others.slice(0, Math.max(0, room - 1))] : [];
  const at = (position: number) => tracks[position] as T;
  return { queue: order.map(at), original: [...order].sort((a, b) => a - b).map(at) };
}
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

export function trackUrl(track: Track, lossless = false): string {
  const suffix = lossless && track.source_audio?.flac ? ".flac" : "";
  return `${streamUrl(track.id)}${suffix}?v=${encodeURIComponent(track.youtube_id)}`;
}
