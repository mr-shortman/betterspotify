/** Sort orders of playlists and the liked songs. */
import type { SortChoice } from "../lib/sortChoice";
import type { Track } from "../lib/types";

/** `custom` is the order in which the playlist was arranged. */
export type TrackSort = "custom" | "added" | "title" | "artist" | "album" | "duration";

export interface SortableTrack {
  track: Track;
  /** When it came into the list; only compared, so any growing number will do. */
  added: number;
}

export function sortKind(by: TrackSort): "date" | "text" | "duration" {
  if (by === "added") return "date";
  return by === "duration" ? "duration" : "text";
}

const collator = new Intl.Collator(undefined, { numeric: true });

function valueOf({ track, added }: SortableTrack, by: Exclude<TrackSort, "custom">): string | number | null {
  switch (by) {
    case "added":
      return added;
    case "title":
      return track.title;
    case "artist":
      return track.artist.name;
    case "album":
      return track.album?.title ?? null;
    case "duration":
      return track.duration_s;
  }
}

function compare(a: string | number, b: string | number): number {
  return typeof a === "number" && typeof b === "number" ? a - b : collator.compare(String(a), String(b));
}

/** Missing values come last in both directions. Equal ones keep the order they have, so that an album stays in order. */
export function sortTracks<T extends SortableTrack>(rows: T[], { by, order }: SortChoice<TrackSort>): T[] {
  if (by === "custom") return rows;
  const direction = order === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = valueOf(a, by);
    const right = valueOf(b, by);
    if (left === null || right === null) return Number(left === null) - Number(right === null);
    return direction * compare(left, right) || (by === "artist" ? compare(a.track.title, b.track.title) : 0);
  });
}
