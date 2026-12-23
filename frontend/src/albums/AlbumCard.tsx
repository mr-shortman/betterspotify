import { ArtistLink } from "../artists/ArtistLink";
import type { Album } from "../lib/types";
import { Cover } from "../tracks/Cover";
import { CoverLink } from "../ui/CoverCard";

interface AlbumCardProps {
  album: Album;
  /** Second line; without it artist · year. */
  subtitle?: string;
}

/** Album card: cover, title and a second line; used in the library, the search and on the artist page. */
export function AlbumCard({ album, subtitle }: AlbumCardProps) {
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
      subtitle={
        subtitle ?? (
          <>
            <ArtistLink artist={album.artist} />
            {album.year !== null && ` · ${album.year}`}
          </>
        )
      }
    />
  );
}
