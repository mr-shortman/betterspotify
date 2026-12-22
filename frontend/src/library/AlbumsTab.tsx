import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { filterByText } from "../lib/text";
import type { Album } from "../lib/types";
import { AlbumCard } from "../albums/AlbumCard";
import { Spinner } from "../ui/Spinner";
import { ListTools } from "./ListTools";

const messages = defineMessages({
  en: {
    title: "Title",
    year: "Year",
    artist: "Artist",
    empty: "No albums yet.",
    noMatches: "No matches.",
    favorites: "Favorites",
    others: "All other albums",
  },
  de: {
    title: "Titel",
    year: "Jahr",
    artist: "Künstler",
    empty: "Noch keine Alben.",
    noMatches: "Keine Treffer.",
    favorites: "Favoriten",
    others: "Alle anderen Alben",
  },
});

type AlbumSort = "title" | "year" | "artist";

function AlbumGrid({ albums }: { albums: Album[] }) {
  return (
    <div className="cover-grid">
      {albums.map((album) => (
        <AlbumCard key={album.id} album={album} />
      ))}
    </div>
  );
}

/** Library "Albums" tab: the favorites first, then all others, filtered and sorted client-side. */
export function AlbumsTab() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<AlbumSort>("title");

  const query = useQuery({
    queryKey: ["albums"],
    queryFn: () => api.get<Album[]>("/api/albums"),
  });

  const albums = useMemo(() => {
    const filtered = filterByText(query.data ?? [], filter, (album) => [album.title, album.artist.name]);
    const sorted = [...filtered];
    if (sort === "title") {
      sorted.sort((a, b) => a.title.localeCompare(b.title));
    } else if (sort === "artist") {
      sorted.sort(
        (a, b) => a.artist.name.localeCompare(b.artist.name) || a.title.localeCompare(b.title),
      );
    } else {
      sorted.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title));
    }
    return sorted;
  }, [query.data, filter, sort]);
  const favorites = albums.filter((album) => album.favorite);
  const others = albums.filter((album) => !album.favorite);

  return (
    <div className="space-y-4">
      <ListTools
        filter={filter}
        onFilter={setFilter}
        sort={sort}
        sorts={[
          { value: "title", label: t("title") },
          { value: "year", label: t("year") },
          { value: "artist", label: t("artist") },
        ]}
        onSort={setSort}
      />

      {query.isPending && <Spinner />}
      {query.isError && <p className="text-sm text-danger">{errorMessage(query.error, locale)}</p>}
      {query.data && albums.length === 0 && (
        <p className="text-text-muted">{filter === "" ? t("empty") : t("noMatches")}</p>
      )}
      {albums.length > 0 && (
        <div className="space-y-6">
          {favorites.length > 0 && (
            <section aria-label={t("favorites")}>
              <h2 className="mb-3">{t("favorites")}</h2>
              <AlbumGrid albums={favorites} />
            </section>
          )}
          {others.length > 0 && (
            <section aria-label={t("others")}>
              {favorites.length > 0 && <h2 className="mb-3">{t("others")}</h2>}
              <AlbumGrid albums={others} />
            </section>
          )}
        </div>
      )}
    </div>
  );
}