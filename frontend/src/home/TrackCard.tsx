import { ArtistLink } from "../artists/ArtistLink";
import type { Track } from "../lib/types";
import { usePlayable } from "../offline/playable";
import { Cover } from "../tracks/Cover";
import { PrivateMark } from "../tracks/PrivateMark";
import { TrackMenu } from "../tracks/TrackMenu";
import { CoverButton } from "../ui/CoverCard";
import { rowCardClass } from "../ui/Row";

interface TrackCardProps {
  track: Track;
  /** Plays the track (the row component passes the row context and index). */
  onPlay: () => void;
}

/** Track card for the home rows; with a mouse the menu appears on hover. */
export function TrackCard({ track, onPlay }: TrackCardProps) {
  const playable = usePlayable(track);
  return (
    <div className={`group/card relative ${rowCardClass} ${playable ? "" : "opacity-45"}`}>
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
        subtitle={
          <span className="flex items-center gap-1.5">
            {track.private && <PrivateMark />}
            <span className="min-w-0 truncate">
              <ArtistLink artist={track.artist} />
            </span>
          </span>
        }
      />
      <div className="absolute top-1.5 right-1.5 rounded-full bg-canvas/75 opacity-0 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100 pointer-coarse:hidden">
        <TrackMenu track={track} />
      </div>
    </div>
  );
}
