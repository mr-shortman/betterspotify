import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Heart } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { useSortChoice, type SortChoice } from "../lib/sortChoice";
import { filterByText } from "../lib/text";
import type { Playlist } from "../lib/types";
import { PlaylistCard } from "../playlists/PlaylistCard";
import { DownloadedChip } from "../offline/DownloadedChip";
import { useOffline } from "../offline/store";
import { useDownloadedFilter } from "../offline/useDownloadedFilter";
import { useListedRadios } from "../radio/actions";
import { RadioCard } from "../radio/RadioItems";
import { CoverLink } from "../ui/CoverCard";
import { Spinner } from "../ui/Spinner";
import { ListTools } from "./ListTools";
import { SortOrderButton } from "./SortOrderButton";

const messages = defineMessages({
  en: {
    liked: "Liked songs",
    likedHint: "Filled by your likes",
    sharedByOthers: "Shared by others",
    empty: "No playlists yet.",
    noMatches: "No matches.",
    noDownloads: "No downloaded playlists.",
    played: "Last played",
    updated: "Last changed",
    created: "Created",
    name: "Name",
  },
  de: {
    liked: "Lieblingssongs",
    likedHint: "Aus deinen Likes",
    sharedByOthers: "Von anderen geteilt",
    empty: "Noch keine Playlists.",
    noMatches: "Keine Treffer.",
    noDownloads: "Keine heruntergeladenen Playlists.",
    played: "Zuletzt gehört",
    updated: "Zuletzt geändert",
    created: "Erstellt",
    name: "Name",
  },
});

type PlaylistSort = "updated" | "played" | "created" | "name";

const SORT_ORDERS = [
  { by: "updated", order: "desc" },
  { by: "played", order: "desc" },
  { by: "created", order: "desc" },
  { by: "name", order: "asc" },
] as const;

/** Playlists that were never heard come last in both directions, in the order of the server: last changed first. */
function sortPlaylists(playlists: Playlist[], { by, order }: SortChoice<PlaylistSort>): Playlist[] {
  const direction = order === "asc" ? 1 : -1;
  return [...playlists].sort((a, b) => {
    if (by === "name") return direction * a.name.localeCompare(b.name);
    if (by === "played") {
      if (!a.last_played_at || !b.last_played_at) return Number(!a.last_played_at) - Number(!b.last_played_at);
      return direction * (Date.parse(a.last_played_at) - Date.parse(b.last_played_at));
    }
    const key = by === "updated" ? "updated_at" : "created_at";
    return direction * (Date.parse(a[key]) - Date.parse(b[key]));
  });
}

/** Library "Playlists" tab: liked songs, radios, own and followed playlists, and those others share. */
export function PlaylistsTab() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [filter, setFilter] = useState("");
  const downloadedFilter = useDownloadedFilter();
  const onlyDownloaded = downloadedFilter.only;
  const { sort, setBy, flip } = useSortChoice<PlaylistSort>("playlists", SORT_ORDERS);
  const sources = useOffline((state) => state.sources);

  const library = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
  });
  const discover = useQuery({
    queryKey: ["playlists", "discover"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=discover"),
  });
  const radios = useListedRadios();

  const isDownloaded = (key: string) => sources.some((source) => source.key === key);
  // All sections together, so that a typo match in one does not stand next to an exact match in another.
  const names = [
    t("liked"),
    ...radios.map(({ seed }) => seed.title),
    ...[...(library.data ?? []), ...(discover.data ?? [])].map((playlist) => playlist.name),
  ];
  const matching = new Set(filterByText(names, filter, (name) => [name]));
  const libraryPlaylists = sortPlaylists(library.data ?? [], sort).filter(
    (playlist) => matching.has(playlist.name) && (!onlyDownloaded || isDownloaded(`playlist:${playlist.id}`)),
  );
  const showLiked = matching.has(t("liked")) && (!onlyDownloaded || isDownloaded("liked"));
  const shownRadios = onlyDownloaded ? [] : radios.filter(({ seed }) => matching.has(seed.title));
  const discoverPlaylists = sortPlaylists(discover.data ?? [], sort).filter((playlist) => matching.has(playlist.name));
  const hasDiscover = !onlyDownloaded && (discover.data?.length ?? 0) > 0;

  return (
    <div className="space-y-6">
      <ListTools
        filter={filter}
        onFilter={setFilter}
        sort={sort.by}
        sorts={[
          { value: "updated", label: t("updated") },
          { value: "played", label: t("played") },
          { value: "created", label: t("created") },
          { value: "name", label: t("name") },
        ]}
        onSort={setBy}
      >
        <SortOrderButton kind={sort.by === "name" ? "text" : "date"} order={sort.order} onFlip={flip} />
        <DownloadedChip filter={downloadedFilter} />
      </ListTools>

      {library.isPending && <Spinner />}
      {library.isError && <p className="text-sm text-danger">{errorMessage(library.error, locale)}</p>}
      {library.data && libraryPlaylists.length === 0 && (filter === "" || !(showLiked || shownRadios.length > 0)) && (
        <p className="text-text-muted">{t(filter !== "" ? "noMatches" : onlyDownloaded ? "noDownloads" : "empty")}</p>
      )}
      {library.data && (showLiked || shownRadios.length > 0 || libraryPlaylists.length > 0) && (
        <div className="cover-grid">
          {showLiked && (
            <CoverLink
              to="/library/liked"
              cover={
                <span className="flex h-full w-full items-center justify-center bg-accent text-on-accent">
                  <Heart size={56} fill="currentColor" aria-hidden="true" />
                </span>
              }
              title={t("liked")}
              subtitle={t("likedHint")}
            />
          )}
          {shownRadios.map((radio) => (
            <RadioCard key={radio.seed_track_id} radio={radio} />
          ))}
          {libraryPlaylists.map((playlist) => (
            <PlaylistCard key={playlist.id} playlist={playlist} />
          ))}
        </div>
      )}

      {hasDiscover && (
        <section>
          <h2 className="mb-3">{t("sharedByOthers")}</h2>
          {discoverPlaylists.length === 0 ? (
            <p className="text-text-muted">{t("noMatches")}</p>
          ) : (
            <div className="cover-grid">
              {discoverPlaylists.map((playlist) => (
                <PlaylistCard key={playlist.id} playlist={playlist} />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}