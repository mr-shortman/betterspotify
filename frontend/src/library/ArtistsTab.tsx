import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { matchesFilter } from "../lib/text";
import type { Artist } from "../lib/types";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    filter: "Filter",
    sortBy: "Sort by",
    name: "Name",
    trackCount: "Track count",
    tracks: "{count} tracks",
    empty: "No artists yet.",
    noMatches: "No matches.",
  },
  de: {
    filter: "Filtern",
    sortBy: "Sortieren nach",
    name: "Name",
    trackCount: "Titelanzahl",
    tracks: "{count} Titel",
    empty: "Noch keine Künstler.",
    noMatches: "Keine Treffer.",
  },
});

type ArtistSort = "name" | "track_count";

/** Library "Artists" tab: the artists with their track counts, filtered and sorted client-side. */
export function ArtistsTab() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<ArtistSort>("name");

  const query = useQuery({
    queryKey: ["artists"],
    queryFn: () => api.get<Artist[]>("/api/artists"),
  });

  const artists = useMemo(() => {
    const filtered = (query.data ?? []).filter((artist) => matchesFilter(filter, artist.name));
    const sorted = [...filtered];
    if (sort === "name") {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      sorted.sort((a, b) => b.track_count - a.track_count || a.name.localeCompare(b.name));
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
            onChange={(event) => setSort(event.target.value as ArtistSort)}
          >
            <option value="name">{t("name")}</option>
            <option value="track_count">{t("trackCount")}</option>
          </select>
        </label>
      </div>

      {query.isPending && <Spinner />}
      {query.isError && <p className="text-sm text-red-400">{errorMessage(query.error, locale)}</p>}
      {query.data && artists.length === 0 && (
        <p className="text-text-muted">{filter === "" ? t("empty") : t("noMatches")}</p>
      )}
      {artists.length > 0 && (
        <ul className="divide-y divide-surface-hover/60">
          {artists.map((artist) => (
            <li key={artist.id}>
              <Link
                to={`/artists/${artist.id}`}
                className="flex items-center justify-between gap-3 px-1 py-2.5 text-sm hover:bg-surface-hover"
              >
                <span className="min-w-0 truncate font-medium">{artist.name}</span>
                <span className="shrink-0 text-text-muted">{t("tracks", { count: artist.track_count })}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}