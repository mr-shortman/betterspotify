import { Link } from "react-router";
import type { Album } from "../lib/types";
import { Cover } from "../tracks/Cover";

/** Album card: cover, title and artist · year; used in the library albums tab and on the artist page (task 034). */
export function AlbumCard({ album }: { album: Album }) {
  return (
    <Link
      to={`/albums/${album.id}`}
      className="block rounded-lg bg-surface-raised p-3 transition-colors hover:bg-surface-hover"
    >
      <Cover
        youtubeId={album.cover_youtube_id ?? ""}
        hasCover={album.cover_youtube_id !== null}
        size={600}
        className="aspect-square w-full"
      />
      <div className="mt-2 truncate font-medium">{album.title}</div>
      <div className="truncate text-xs text-text-muted">
        {album.artist.name}
        {album.year !== null && ` · ${album.year}`}
      </div>
    </Link>
  );
}