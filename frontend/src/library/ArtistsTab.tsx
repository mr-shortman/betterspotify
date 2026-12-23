import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import { filterByText } from "../lib/text";
import type { Artist } from "../lib/types";
import { DuplicateArtists } from "../artists/DuplicateArtists";
import { Spinner } from "../ui/Spinner";
import { ListTools } from "./ListTools";

const messages = defineMessages({
  en: {
    name: "Name",
    trackCount: "Track count",
    tracks: "{count} tracks",
    empty: "No artists yet.",
    noDownloads: "No downloaded artists.",
    noMatches: "No matches.",
  },
  de: {
    name: "Name",
    trackCount: "Titelanzahl",
    tracks: "{count} Titel",
    empty: "Noch keine Künstler.",
    noDownloads: "Keine heruntergeladenen Künstler.",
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

  const online = useConnection((state) => state.online);

  const query = useQuery({
    queryKey: ["artists"],
    queryFn: () => api.get<Artist[]>("/api/artists"),
  });

  const artists = useMemo(() => {
    const filtered = filterByText(query.data ?? [], filter, (artist) => [artist.name]);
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
      <ListTools
        filter={filter}
        onFilter={setFilter}
        sort={sort}
        sorts={[
          { value: "name", label: t("name") },
          { value: "track_count", label: t("trackCount") },
        ]}
        onSort={setSort}
      >
        <DuplicateArtists />
      </ListTools>

      {query.isPending && <Spinner />}
      {query.isError && <p className="text-sm text-danger">{errorMessage(query.error, locale)}</p>}
      {query.data && artists.length === 0 && (
        <p className="text-text-muted">{t(filter !== "" ? "noMatches" : online ? "empty" : "noDownloads")}</p>
      )}
      {artists.length > 0 && (
        <ul className="grid grid-cols-1 gap-x-6 sm:grid-cols-2 xl:grid-cols-3">
          {artists.map((artist) => (
            <li key={artist.id}>
              <Link
                to={`/artists/${artist.id}`}
                className="flex min-h-15 items-center gap-3 rounded-2xl px-2 hover:bg-surface-raised"
              >
                <span
                  aria-hidden="true"
                  className="hero flex size-11 shrink-0 items-center justify-center rounded-full font-semibold uppercase"
                >
                  {artist.name.slice(0, 1)}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{artist.name}</span>
                  <span className="block text-sm text-text-muted">{t("tracks", { count: artist.track_count })}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}