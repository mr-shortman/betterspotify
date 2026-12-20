import { Link } from "react-router";
import { defineMessages, useT } from "../i18n";
import type { Playlist } from "../lib/types";
import { PlaylistCover } from "./PlaylistCover";

const messages = defineMessages({
  en: {
    trackCount: "{count} tracks",
  },
  de: {
    trackCount: "{count} Titel",
  },
});

interface PlaylistCardProps {
  playlist: Playlist;
}

/** Card for a playlist in a grid: cover, name and track count, linking to the playlist view. */
export function PlaylistCard({ playlist }: PlaylistCardProps) {
  const t = useT(messages);
  return (
    <Link
      to={`/playlists/${playlist.id}`}
      className="block rounded-lg bg-surface-raised p-3 transition-colors hover:bg-surface-hover"
    >
      <PlaylistCover playlist={playlist} size={160} />
      <div className="mt-2 truncate font-medium">{playlist.name}</div>
      <div className="text-xs text-text-muted">{t("trackCount", { count: playlist.track_count })}</div>
    </Link>
  );
}