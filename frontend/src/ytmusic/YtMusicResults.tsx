/** YouTube Music part of the search page (SPEC §3.9, §6.2): artists, songs and albums. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { YtMusicSearchResult } from "../lib/types";
import { CoverLink } from "../ui/CoverCard";
import { Spinner } from "../ui/Spinner";
import { ArtistNames } from "./ArtistNames";
import { messages } from "./messages";
import { SongList } from "./SongList";
import { Thumbnail } from "./Thumbnail";

export const YTMUSIC_STALE_MS = 5 * 60_000;

/** Shown next to the library results, so only the best ones; a filter asks for more of one kind. */
const SONGS_SHORT = 8;

export type YtMusicFilter = "all" | "tracks" | "albums" | "artists";

export function YtMusicResults({ query, filter = "all" }: { query: string; filter?: YtMusicFilter }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const search = useQuery({
    queryKey: ["ytmusic", "search", query],
    queryFn: () => api.get<YtMusicSearchResult>(`/api/ytmusic/search?q=${encodeURIComponent(query)}`),
    staleTime: YTMUSIC_STALE_MS,
    placeholderData: keepPreviousData,
  });

  if (search.isPending) return <Spinner />;
  if (search.isError) return <p className="text-sm text-danger">{errorMessage(search.error, locale)}</p>;
  const shows = (kind: YtMusicFilter) => filter === "all" || filter === kind;
  const songs = shows("tracks") ? search.data.songs.slice(0, filter === "all" ? SONGS_SHORT : undefined) : [];
  const albums = shows("albums") ? search.data.albums : [];
  const artists = shows("artists") ? search.data.artists : [];
  if (songs.length + albums.length + artists.length === 0) {
    return <p className="text-text-muted">{t("noResults", { q: query })}</p>;
  }

  return (
    <>
      {artists.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {artists.map((artist) => (
            <Link key={artist.channel_id} to={`/ytmusic/artists/${artist.channel_id}`} className="chip max-w-full pl-1.5!">
              <Thumbnail url={artist.thumbnail_url} className="size-8 rounded-full" />
              <span className="truncate">{artist.name}</span>
            </Link>
          ))}
        </div>
      )}
      {songs.length > 0 && <SongList songs={songs} />}
      {albums.length > 0 && (
        <div className="cover-grid">
          {albums.map((album) => (
            <CoverLink
              key={album.browse_id}
              to={`/ytmusic/albums/${album.browse_id}`}
              cover={<Thumbnail url={album.thumbnail_url} className="h-full w-full" />}
              title={album.title}
              subtitle={
                <>
                  {t(`kind_${album.kind}`)}
                  {album.artists.length > 0 && " · "}
                  <ArtistNames of={album} />
                  {album.year !== null && ` · ${album.year}`}
                </>
              }
            />
          ))}
        </div>
      )}
    </>
  );
}
