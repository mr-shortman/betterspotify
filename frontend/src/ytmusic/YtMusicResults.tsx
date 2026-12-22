/** YouTube Music part of the search page (SPEC §3.9, §6.2): artists, songs and albums. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { YtMusicSearchResult } from "../lib/types";
import { Spinner } from "../ui/Spinner";
import { messages } from "./messages";
import { SongList } from "./SongList";
import { Thumbnail } from "./Thumbnail";

export const YTMUSIC_STALE_MS = 5 * 60_000;

export function YtMusicResults({ query }: { query: string }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const search = useQuery({
    queryKey: ["ytmusic", "search", query],
    queryFn: () => api.get<YtMusicSearchResult>(`/api/ytmusic/search?q=${encodeURIComponent(query)}`),
    staleTime: YTMUSIC_STALE_MS,
    placeholderData: keepPreviousData,
  });

  if (search.isPending) return <Spinner />;
  if (search.isError) return <p className="text-sm text-red-400">{errorMessage(search.error, locale)}</p>;
  const { songs, albums, artists } = search.data;
  if (songs.length + albums.length + artists.length === 0) {
    return <p className="text-text-muted">{t("noResults", { q: query })}</p>;
  }

  return (
    <>
      {artists.length > 0 && (
        <section>
          <h2 className="mb-2 text-lg font-semibold">{t("artists")}</h2>
          <div className="flex flex-wrap gap-2">
            {artists.map((artist) => (
              <Link
                key={artist.channel_id}
                to={`/ytmusic/artists/${artist.channel_id}`}
                className="flex max-w-full items-center gap-2 rounded-full bg-surface-raised py-1 pl-1 pr-4 text-sm transition-colors hover:bg-surface-hover"
              >
                <Thumbnail url={artist.thumbnail_url} className="h-9 w-9 rounded-full" />
                <span className="truncate">{artist.name}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {albums.length > 0 && (
        <section>
          <h2 className="mb-2 text-lg font-semibold">{t("albums")}</h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            {albums.map((album) => (
              <Link
                key={album.browse_id}
                to={`/ytmusic/albums/${album.browse_id}`}
                className="block rounded-lg bg-surface-raised p-3 transition-colors hover:bg-surface-hover"
              >
                <Thumbnail url={album.thumbnail_url} className="aspect-square w-full rounded" />
                <div className="mt-2 truncate font-medium">{album.title}</div>
                <div className="truncate text-xs text-text-muted">
                  {[t(`kind_${album.kind}`), album.artists.join(", "), album.year].filter(Boolean).join(" · ")}
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {songs.length > 0 && (
        <section>
          <h2 className="mb-2 text-lg font-semibold">{t("songs")}</h2>
          <SongList songs={songs} />
        </section>
      )}
    </>
  );
}
