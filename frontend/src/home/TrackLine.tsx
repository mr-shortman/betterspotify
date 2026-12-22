/** One line of a compact track list: cover, title and artist, plays on click, the artist is a link; the menu is at the end. */
import { ArtistLink } from "../artists/ArtistLink";
import type { Track } from "../lib/types";
import { currentTrack, usePlayer } from "../player/store";
import { usePlayable } from "../offline/playable";
import { formatDuration } from "../lib/format";
import { Cover } from "../tracks/Cover";
import { TrackMenu } from "../tracks/TrackMenu";

export function TrackLine({ track, onPlay }: { track: Track; onPlay: () => void }) {
  const playable = usePlayable(track);
  const isCurrent = usePlayer((state) => currentTrack(state)?.id === track.id);
  return (
    <li className="flex items-center rounded-2xl pr-1 hover:bg-surface-raised md:pl-2">
      <div className={`relative flex min-h-15 min-w-0 flex-1 items-center gap-3 ${playable ? "" : "opacity-45"}`}>
        <Cover youtubeId={track.youtube_id} hasCover={track.has_cover} size={120} className="size-11.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            disabled={!playable}
            className={`stretched block w-full truncate text-left font-semibold ${isCurrent ? "text-accent" : ""}`}
            onClick={onPlay}
          >
            {track.title}
          </button>
          <div className="truncate text-sm text-text-muted">
            <ArtistLink artist={track.artist} />
          </div>
        </div>
        <span className="pr-1 text-sm text-text-muted tabular-nums">{formatDuration(track.duration_s)}</span>
      </div>
      <TrackMenu track={track} />
    </li>
  );
}
