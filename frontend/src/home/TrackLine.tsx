/** One line of a compact track list: cover, title and artist, plays on click; the menu is at the end. */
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
      <button
        type="button"
        disabled={!playable}
        className="flex min-h-15 min-w-0 flex-1 items-center gap-3 rounded-2xl text-left disabled:opacity-45"
        onClick={onPlay}
      >
        <Cover youtubeId={track.youtube_id} hasCover={track.has_cover} size={120} className="size-11.5 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className={`block truncate font-semibold ${isCurrent ? "text-accent" : ""}`}>{track.title}</span>
          <span className="block truncate text-sm text-text-muted">{track.artist.name}</span>
        </span>
        <span className="pr-1 text-sm text-text-muted tabular-nums">{formatDuration(track.duration_s)}</span>
      </button>
      <TrackMenu track={track} />
    </li>
  );
}
