/** The order this browser shows a playlist in; playing it from elsewhere uses the same one. */
import { useSortChoice, type SortChoice } from "../lib/sortChoice";
import type { PlaylistEntry } from "../lib/types";
import { sortTracks, type TrackSort } from "../tracks/sortTracks";

const SORT_ORDERS = [
  { by: "custom", order: "asc" },
  { by: "added", order: "desc" },
  { by: "title", order: "asc" },
  { by: "artist", order: "asc" },
  { by: "album", order: "asc" },
  { by: "duration", order: "asc" },
] as const;

export function usePlaylistSort(playlistId: number) {
  return useSortChoice<TrackSort>(`playlist:${playlistId}`, SORT_ORDERS);
}

export function sortEntries(entries: PlaylistEntry[], sort: SortChoice<TrackSort>) {
  return sortTracks(
    entries.map((entry) => ({ ...entry, added: Date.parse(entry.added_at) })),
    sort,
  );
}
