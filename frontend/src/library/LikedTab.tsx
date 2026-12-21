import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { matchesFilter } from "../lib/text";
import type { Track } from "../lib/types";
import { DownloadButton } from "../offline/DownloadButton";
import { currentTrack, usePlayer } from "../player/store";
import { TrackTable } from "../tracks/TrackTable";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    filter: "Filter",
    sortBy: "Sort by",
    dateLiked: "Date liked",
    title: "Title",
    artist: "Artist",
    empty: "No liked songs yet.",
    noMatches: "No matches.",
  },
  de: {
    filter: "Filtern",
    sortBy: "Sortieren nach",
    dateLiked: "Datum des Likens",
    title: "Titel",
    artist: "Künstler",
    empty: "Noch keine favorisierten Titel.",
    noMatches: "Keine Treffer.",
  },
});

type LikedSort = "liked_at" | "title" | "artist";

/** Library "Liked songs" tab: the liked tracks, with a client-side filter and sort. */
export function LikedTab() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<LikedSort>("liked_at");
  const playContext = usePlayer((state) => state.playContext);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);

  const query = useQuery({
    queryKey: ["likes"],
    queryFn: () => api.get<Track[]>("/api/likes"),
  });

  const tracks = useMemo(() => {
    const filtered = (query.data ?? []).filter((track) =>
      matchesFilter(filter, track.title, track.artist.name, track.album?.title),
    );
    if (sort === "liked_at") return filtered;
    const sorted = [...filtered];
    if (sort === "title") {
      sorted.sort((a, b) => a.title.localeCompare(b.title));
    } else {
      sorted.sort(
        (a, b) => a.artist.name.localeCompare(b.artist.name) || a.title.localeCompare(b.title),
      );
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
            onChange={(event) => setSort(event.target.value as LikedSort)}
          >
            <option value="liked_at">{t("dateLiked")}</option>
            <option value="title">{t("title")}</option>
            <option value="artist">{t("artist")}</option>
          </select>
        </label>
        <DownloadButton
          source={{
            key: "liked",
            type: "liked",
            id: null,
            name: "",
            tracks: query.data ?? [],
          }}
        />
      </div>

      {query.isPending && <Spinner />}
      {query.isError && <p className="text-sm text-red-400">{errorMessage(query.error, locale)}</p>}
      {query.data && tracks.length === 0 && (
        <p className="text-text-muted">{filter === "" ? t("empty") : t("noMatches")}</p>
      )}
      {tracks.length > 0 && (
        <TrackTable
          tracks={tracks}
          onPlay={(_track, index) => playContext(tracks, index, { type: "liked", id: null })}
          currentTrackId={currentTrackId}
          showAdded={false}
        />
      )}
    </div>
  );
}