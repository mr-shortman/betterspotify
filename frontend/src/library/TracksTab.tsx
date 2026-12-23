import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Link } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Page, Track } from "../lib/types";
import { offlineAnswer } from "../offline/answers";
import { DownloadedChip } from "../offline/DownloadedChip";
import { useOffline } from "../offline/store";
import { useDownloadedFilter } from "../offline/useDownloadedFilter";
import { currentTrack, usePlayer } from "../player/store";
import { Spinner } from "../ui/Spinner";
import { TrackTable } from "../tracks/TrackTable";
import { ListTools } from "./ListTools";

const messages = defineMessages({
  en: {
    addedAt: "Date added",
    title: "Title",
    artist: "Artist",
    album: "Album",
    duration: "Duration",
    order: "Sort order",
    ascending: "Ascending",
    descending: "Descending",
    addedByMe: "Added by me",
    readyOnly: "Ready only",
    empty: "No tracks yet.",
    noDownloads: "No downloaded tracks.",
    importLink: "Find music",
  },
  de: {
    addedAt: "Hinzugefügt",
    title: "Titel",
    artist: "Künstler",
    album: "Album",
    duration: "Dauer",
    order: "Sortierreihenfolge",
    ascending: "Aufsteigend",
    descending: "Absteigend",
    addedByMe: "Von mir hinzugefügt",
    readyOnly: "Nur bereit",
    empty: "Noch keine Titel.",
    noDownloads: "Keine heruntergeladenen Titel.",
    importLink: "Musik finden",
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

  const downloadedFilter = useDownloadedFilter();
  const downloaded = useOffline((state) => (downloadedFilter.only ? state.available : null));

  const query = useInfiniteQuery({
    queryKey: ["tracks", { sort, order, added_by: addedByMe ? "me" : null, status, downloaded: downloaded?.size ?? null }],
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ sort, order, limit: "50" });
      if (addedByMe) params.set("added_by", "me");
      if (status === "ready") params.set("status", "ready");
      if (pageParam) params.set("cursor", pageParam);
      const path = `/api/tracks?${params.toString()}`;
      return downloadedFilter.only ? ((await offlineAnswer(path)) as Page<Track>) : api.get<Page<Track>>(path);
    },
    // The list grows with every downloaded song.
    placeholderData: downloadedFilter.only ? keepPreviousData : undefined,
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

  const OrderIcon = order === "asc" ? ArrowUp : ArrowDown;

  return (
    <div className="space-y-4">
      <ListTools
        sort={sort}
        sorts={[
          { value: "added_at", label: t("addedAt") },
          { value: "title", label: t("title") },
          { value: "artist", label: t("artist") },
          { value: "album", label: t("album") },
          { value: "duration", label: t("duration") },
        ]}
        onSort={handleSortChange}
      >
        <button
          type="button"
          aria-label={t("order")}
          title={t("order")}
          className="chip"
          onClick={() => setOrder((value) => (value === "asc" ? "desc" : "asc"))}
        >
          <OrderIcon size={18} aria-hidden="true" />
          {order === "asc" ? t("ascending") : t("descending")}
        </button>
        <button
          type="button"
          className="chip"
          aria-pressed={addedByMe}
          onClick={() => setAddedByMe((value) => !value)}
        >
          {t("addedByMe")}
        </button>
        <button
          type="button"
          className="chip"
          aria-pressed={status === "ready"}
          onClick={() => setStatus((value) => (value === "ready" ? "all" : "ready"))}
        >
          {t("readyOnly")}
        </button>
        <DownloadedChip filter={downloadedFilter} />
      </ListTools>

      {query.isPending && <Spinner />}
      {query.isError && <p className="text-sm text-danger">{errorMessage(query.error, locale)}</p>}
      {!query.isPending && !query.isError && tracks.length === 0 && (
        <div className="space-y-2 text-text-muted">
          <p>{t(downloadedFilter.only ? "noDownloads" : "empty")}</p>
          {!downloadedFilter.only && (
            <Link to="/search" className="text-accent hover:underline">
              {t("importLink")}
            </Link>
          )}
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
