import { Play } from "lucide-react";
import type { Track } from "../lib/types";
import { Cover } from "../tracks/Cover";
import { TrackMenu } from "../tracks/TrackMenu";

interface TrackCardProps {
  track: Track;
  /** Plays the track (the row component passes the row context and index). */
  onPlay: () => void;
}

/** 160 px track card for the home rows: cover, title and artist; a play badge appears on hover or focus. */
export function TrackCard({ track, onPlay }: TrackCardProps) {
  return (
    <div className="group relative w-40 shrink-0 snap-start">
      <button type="button" onClick={onPlay} className="block w-full text-left">
        <div className="relative">
          <Cover youtubeId={track.youtube_id} hasCover={track.has_cover} size={600} className="h-40 w-40" />
          <span
            aria-hidden="true"
            className="absolute bottom-1.5 right-1.5 flex h-10 w-10 items-center justify-center rounded-full bg-accent text-white opacity-0 shadow transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
          >
            <Play size={20} fill="currentColor" />
          </span>
        </div>
        <div className="mt-2 truncate text-sm font-medium">{track.title}</div>
        <div className="truncate text-xs text-text-muted">{track.artist.name}</div>
      </button>
      <div className="absolute right-1 top-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <TrackMenu track={track} />
      </div>
    </div>
  );
}