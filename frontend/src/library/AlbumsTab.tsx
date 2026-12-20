import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { matchesFilter } from "../lib/text";
import type { Album } from "../lib/types";
import { Cover } from "../tracks/Cover";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    filter: "Filter",
    sortBy: "Sort by",
    title: "Title",
    year: "Year",
    artist: "Artist",
    empty: "No albums yet.",
    noMatches: "No matches.",
  },
  de: {
    filter: "Filtern",
    sortBy: "Sortieren nach",
    title: "Titel",
    year: "Jahr",
    artist: "Künstler",
    empty: "Noch keine Alben.",
    noMatches: "Keine Treffer.",
  },
});

type AlbumSort = "title" | "year" | "artist";

const gridClass = "grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5";

/** Library "Albums" tab: album covers with title, artist and year, filtered and sorted client-side. */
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
    const filtered = (query.data ?? []).filter((album) =>
      matchesFilter(filter, album.title, album.artist.name),
    );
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <input
          type="search"
          aria-label={t("filter")}
          placeholder={t("filter")}
          className="w-64 rounded border border-surface-hover bg-surface px-2 py-1.5 text-sm"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <label className="flex items-center gap-2">
          <span className="text-text-muted">{t("sortBy")}</span>
          <select
            className="rounded border border-surface-hover bg-surface-raised px-2 py-1.5"
            value={sort}
            onChange={(event) => setSort(event.target.value as AlbumSort)}
          >
            <option value="title">{t("title")}</option>
            <option value="year">{t("year")}</option>
            <option value="artist">{t("artist")}</option>
          </select>
        </label>
      </div>

      {query.isPending && <Spinner />}
      {query.isError && <p className="text-sm text-red-400">{errorMessage(query.error, locale)}</p>}
      {query.data && albums.length === 0 && (
        <p className="text-text-muted">{filter === "" ? t("empty") : t("noMatches")}</p>
      )}
      {albums.length > 0 && (
        <div className={gridClass}>
          {albums.map((album) => (
            <Link
              key={album.id}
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
          ))}
        </div>
      )}
    </div>
  );
}