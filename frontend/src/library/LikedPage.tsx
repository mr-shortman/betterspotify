import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Heart } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { useSortChoice } from "../lib/sortChoice";
import { filterByText } from "../lib/text";
import type { Track } from "../lib/types";
import { DownloadButton } from "../offline/DownloadButton";
import { PlayActions } from "../player/PlayActions";
import { currentTrack, usePlayer } from "../player/store";
import { sortKind, sortTracks, type TrackSort } from "../tracks/sortTracks";
import { TrackTable } from "../tracks/TrackTable";
import { DetailHeader } from "../ui/DetailHeader";
import { Spinner } from "../ui/Spinner";
import { ListTools } from "./ListTools";
import { SortOrderButton } from "./SortOrderButton";

const messages = defineMessages({
  en: {
    kind: "Playlist, filled by your likes",
    heading: "Liked songs",
    trackCount: "{count} tracks",
    dateLiked: "Date liked",
    title: "Title",
    artist: "Artist",
    empty: "No liked songs yet.",
    noMatches: "No matches.",
  },
  de: {
    kind: "Playlist aus deinen Likes",
    heading: "Lieblingssongs",
    trackCount: "{count} Titel",
    dateLiked: "Geliked",
    title: "Titel",
    artist: "Künstler",
    empty: "Noch keine Lieblingssongs.",
    noMatches: "Keine Treffer.",
  },
});

const SORT_ORDERS = [
  { by: "added", order: "desc" },
  { by: "title", order: "asc" },
  { by: "artist", order: "asc" },
] as const;

/** The liked songs (`/library/liked`) look like a playlist, with a client-side filter and sort. */
export function LikedPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [filter, setFilter] = useState("");
  const { sort, setBy, flip } = useSortChoice<TrackSort>("liked", SORT_ORDERS);
  const playContext = usePlayer((state) => state.playContext);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);

  const query = useQuery({
    queryKey: ["likes"],
    queryFn: () => api.get<Track[]>("/api/likes"),
  });

  const tracks = useMemo(() => {
    const filtered = filterByText(query.data ?? [], filter, (track) => [
      track.title,
      track.artist.name,
      track.album?.title,
    ]);
    // The server sends the last liked track first.
    const rows = filtered.map((track, index) => ({ track, added: -index }));
    return sortTracks(rows, { by: sort.by, order: sort.order }).map((row) => row.track);
  }, [query.data, filter, sort.by, sort.order]);

  return (
    <div className="page">
      <DetailHeader
        cover={
          <div className="flex h-full w-full items-center justify-center bg-accent text-on-accent" aria-hidden="true">
            <Heart size={76} fill="currentColor" />
          </div>
        }
        kind={t("kind")}
        title={t("heading")}
        actions={
          <>
            <PlayActions tracks={tracks} context={{ type: "liked", id: null }} />
            <DownloadButton source={{ key: "liked", type: "liked", id: null, name: "", tracks: query.data ?? [] }} />
          </>
        }
      >
        {query.data && t("trackCount", { count: query.data.length })}
      </DetailHeader>
      <ListTools
        filter={filter}
        onFilter={setFilter}
        sort={sort.by}
        sorts={[
          { value: "added", label: t("dateLiked") },
          { value: "title", label: t("title") },
          { value: "artist", label: t("artist") },
        ]}
        onSort={setBy}
      >
        <SortOrderButton kind={sortKind(sort.by)} order={sort.order} onFlip={flip} />
      </ListTools>

      {query.isPending && <Spinner />}
      {query.isError && <p className="text-sm text-danger">{errorMessage(query.error, locale)}</p>}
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