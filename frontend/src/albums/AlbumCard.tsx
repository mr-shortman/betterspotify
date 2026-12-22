import type { Album } from "../lib/types";
import { Cover } from "../tracks/Cover";
import { CoverLink } from "../ui/CoverCard";

/** Album card: cover, title and artist · year; used in the library and on the artist page. */
export function AlbumCard({ album }: { album: Album }) {
  return (
    <CoverLink
      to={`/albums/${album.id}`}
      cover={
        <Cover
          youtubeId={album.cover_youtube_id ?? ""}
          hasCover={album.cover_youtube_id !== null}
          size={600}
          className="h-full w-full rounded-none"
        />
      }
      title={album.title}
      subtitle={album.year === null ? album.artist.name : `${album.artist.name} · ${album.year}`}
    />
  );
}
