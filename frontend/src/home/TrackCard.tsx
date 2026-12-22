import type { Track } from "../lib/types";
import { Cover } from "../tracks/Cover";
import { TrackMenu } from "../tracks/TrackMenu";
import { CoverButton } from "../ui/CoverCard";

interface TrackCardProps {
  track: Track;
  /** Plays the track (the row component passes the row context and index). */
  onPlay: () => void;
}

/** Track card for the home rows; with a mouse the menu appears on hover. */
export function TrackCard({ track, onPlay }: TrackCardProps) {
  return (
    <div className="group/card relative w-36.5 shrink-0 snap-start md:w-38">
      <CoverButton
        onClick={onPlay}
        cover={
          <Cover
            youtubeId={track.youtube_id}
            hasCover={track.has_cover}
            size={600}
            className="h-full w-full rounded-none"
          />
        }
        title={track.title}
        subtitle={track.artist.name}
      />
      <div className="absolute top-1.5 right-1.5 rounded-full bg-canvas/75 opacity-0 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100 pointer-coarse:hidden">
        <TrackMenu track={track} />
      </div>
    </div>
  );
}
