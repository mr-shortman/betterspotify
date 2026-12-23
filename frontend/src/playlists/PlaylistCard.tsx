import { defineMessages, useT } from "../i18n";
import type { Playlist } from "../lib/types";
import { CoverLink } from "../ui/CoverCard";
import { PlaylistCover } from "./PlaylistCover";
import { usePlaylistMenu } from "./PlaylistMenu";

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
  const { onContextMenu, menu } = usePlaylistMenu(playlist);
  return (
    <>
      <CoverLink
        to={`/playlists/${playlist.id}`}
        cover={<PlaylistCover playlist={playlist} size={600} className="h-full w-full rounded-none" />}
        title={playlist.name}
        subtitle={t("trackCount", { count: playlist.track_count })}
        onContextMenu={onContextMenu}
      />
      {menu}
    </>
  );
}
