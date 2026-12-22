import { ListMusic } from "lucide-react";
import { Cover } from "../tracks/Cover";

/** Cover data of a playlist, as used by the cover component (a subset of `Playlist`). */
export interface PlaylistCoverData {
  id: number;
  cover_youtube_ids: string[];
  has_custom_cover: boolean;
  updated_at: string;
}

interface PlaylistCoverProps {
  playlist: PlaylistCoverData;
  /** Resolution of a single cover; the collage always uses small ones. */
  size: 120 | 600;
  /** Sets the box: width, height and corners. */
  className: string;
}

/**
 * Playlist cover: custom image when uploaded, otherwise a 2×2 collage of the first four distinct covers;
 * with one to three covers the first one is shown full size, without any a placeholder (task 032).
 */
export function PlaylistCover({ playlist, size, className }: PlaylistCoverProps) {
  if (playlist.has_custom_cover) {
    return (
      <img
        src={`/api/playlists/${playlist.id}/cover?v=${playlist.updated_at}`}
        alt=""
        loading="lazy"
        className={`object-cover ${className}`}
      />
    );
  }

  const ids = playlist.cover_youtube_ids.slice(0, 4);
  if (ids.length === 0) {
    return (
      <div
        className={`flex items-center justify-center bg-surface-hover text-text-muted ${className}`}
        aria-hidden="true"
      >
        <ListMusic size={size === 120 ? 18 : 40} />
      </div>
    );
  }

  if (ids.length < 4) {
    const first = ids[0];
    return <Cover youtubeId={first ?? ""} hasCover size={size} className={className} />;
  }

  return (
    <div
      className={`grid grid-cols-2 overflow-hidden ${className}`}
      aria-hidden="true"
    >
      {ids.map((youtubeId) => (
        <Cover key={youtubeId} youtubeId={youtubeId} hasCover size={120} className="h-full w-full rounded-none" />
      ))}
    </div>
  );
}