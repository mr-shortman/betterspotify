import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Page, Track } from "../lib/types";
import { currentTrack, usePlayer } from "../player/store";
import { Spinner } from "../ui/Spinner";
import { TrackTable } from "../tracks/TrackTable";

const messages = defineMessages({
  en: {
    heading: "All tracks",
    sortBy: "Sort by",
    addedAt: "Date added",
    title: "Title",
    artist: "Artist",
    album: "Album",
    duration: "Duration",
    order: "Sort order",
    ascending: "Ascending",
    descending: "Descending",
    addedByMe: "Added by me",
    statusLabel: "Status",
    all: "All",
    readyOnly: "Ready only",
    empty: "No tracks yet.",
    importLink: "Import tracks",
  },
  de: {
    heading: "Alle Titel",
    sortBy: "Sortieren nach",
    addedAt: "Hinzugefügt",
    title: "Titel",
    artist: "Künstler",
    album: "Album",
    duration: "Dauer",
    order: "Sortierreihenfolge",
    ascending: "Aufsteigend",
    descending: "Absteigend",
    addedByMe: "Von mir hinzugefügt",
    statusLabel: "Status",
    all: "Alle",
    readyOnly: "Nur bereit",
    empty: "Noch keine Titel.",
    importLink: "Titel importieren",
  },
});

type TrackSort = "added_at" | "title" | "artist" | "album" | "duration";

/** Content of the library "All tracks" tab: server-side sorted track list with infinite scroll. */
export function TracksTab() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [sort, setSort] = useState<TrackSort>("added_at");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [addedByMe, setAddedByMe] = useState(false);
  const [status, setStatus] = useState<"all" | "ready">("all");
  const sentinelRef = useRef<HTMLDivElement>(null);
  const playContext = usePlayer((state) => state.playContext);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);

  const query = useInfiniteQuery({
    queryKey: ["tracks", { sort, order, added_by: addedByMe ? "me" : null, status }],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ sort, order, limit: "50" });
      if (addedByMe) params.set("added_by", "me");
      if (status === "ready") params.set("status", "ready");
      if (pageParam) params.set("cursor", pageParam);
      return api.get<Page<Track>>(`/api/tracks?${params.toString()}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.next_cursor,
  });

  const tracks = query.data?.pages.flatMap((page) => page.items) ?? [];
  const hasNextPage = query.hasNextPage;

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasNextPage) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && hasNextPage && !query.isFetchingNextPage) {
          void query.fetchNextPage();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasNextPage, query.isFetchingNextPage, query.fetchNextPage]);

  function handleSortChange(next: TrackSort) {
    setSort(next);
    setOrder(next === "added_at" ? "desc" : "asc");
  }

  return (
    <div className="p-6">
      <h1 className="mb-4 text-2xl font-bold">{t("heading")}</h1>
      <div className="mb-4 flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <span className="text-text-muted">{t("sortBy")}</span>
          <select
            className="rounded border border-surface-hover bg-surface-raised px-2 py-1.5"
            value={sort}
            onChange={(event) => handleSortChange(event.target.value as TrackSort)}
          >
            <option value="added_at">{t("addedAt")}</option>
            <option value="title">{t("title")}</option>
            <option value="artist">{t("artist")}</option>
            <option value="album">{t("album")}</option>
            <option value="duration">{t("duration")}</option>
          </select>
        </label>
        <button
          type="button"
          aria-label={t("order")}
          title={t("order")}
          className="rounded border border-surface-hover bg-surface-raised px-2 py-1.5"
          onClick={() => setOrder((value) => (value === "asc" ? "desc" : "asc"))}
        >
          {order === "asc" ? t("ascending") : t("descending")}
        </button>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={addedByMe}
            onChange={(event) => setAddedByMe(event.target.checked)}
          />
          <span>{t("addedByMe")}</span>
        </label>
        <label className="flex items-center gap-2">
          <span className="text-text-muted">{t("statusLabel")}</span>
          <select
            className="rounded border border-surface-hover bg-surface-raised px-2 py-1.5"
            value={status}
            onChange={(event) => setStatus(event.target.value as "all" | "ready")}
          >
            <option value="all">{t("all")}</option>
            <option value="ready">{t("readyOnly")}</option>
          </select>
        </label>
      </div>

      {query.isPending && <Spinner />}
      {query.isError && <p className="text-sm text-red-400">{errorMessage(query.error, locale)}</p>}
      {!query.isPending && !query.isError && tracks.length === 0 && (
        <div className="space-y-2 text-text-muted">
          <p>{t("empty")}</p>
          <Link to="/import" className="text-accent hover:underline">
            {t("importLink")}
          </Link>
        </div>
      )}
      {tracks.length > 0 && (
        <TrackTable
          tracks={tracks}
          onPlay={(_track, index) => playContext(tracks, index, { type: "tracks", id: null })}
          currentTrackId={currentTrackId}
        />
      )}
      <div ref={sentinelRef} data-testid="tracks-sentinel" className="h-1" />
      {query.isFetchingNextPage && <Spinner className="mt-4 h-5 w-5" />}
    </div>
  );
}
