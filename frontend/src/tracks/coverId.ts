import type { Track } from "../lib/types";

/** The id of the cover a track shows, `null` when it has none. */
export function coverId(track: Pick<Track, "cover_id" | "has_cover" | "youtube_id">): string | null {
  // Missing in tracks that a device stored before 2026-12-24: covers had no id of their own.
  if (track.cover_id === undefined) return track.has_cover ? track.youtube_id : null;
  return track.cover_id;
}
