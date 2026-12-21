/** Album page (task 034, SPEC §6.2): cover, info and the track list without the album column. */
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { Play, Shuffle } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDuration } from "../lib/format";
import type { AlbumDetail, Track } from "../lib/types";
import { matchesContext } from "../player/context";
import { currentTrack, usePlayer } from "../player/store";
import { Button } from "../ui/Button";
import { Cover } from "../tracks/Cover";
import { Spinner } from "../ui/Spinner";
import { TrackTable } from "../tracks/TrackTable";

const messages = defineMessages({
  en: {
    albumLabel: "Album",
    trackCount: "{count} tracks",
    play: "Play",
    shuffle: "Shuffle",
    noTracks: "No tracks.",
    backToLibrary: "Back to library",
  },
  de: {
    albumLabel: "Album",
    trackCount: "{count} Titel",
    play: "Abspielen",
    shuffle: "Zufallswiedergabe",
    noTracks: "Keine Titel.",
    backToLibrary: "Zurück zur Bibliothek",
  },
});

export function AlbumPage() {
  const { id } = useParams<{ id: string }>();
  const albumId = Number(id);
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const playContext = usePlayer((state) => state.playContext);
  const toggleShuffle = usePlayer((state) => state.toggleShuffle);
  const shuffle = usePlayer((state) => state.shuffle);
  const context = usePlayer((state) => state.context);
  const queueLength = usePlayer((state) => state.queue.length);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);

  const detailQuery = useQuery({
    queryKey: ["album", albumId],
    queryFn: () => api.get<AlbumDetail>(`/api/albums/${albumId}`),
  });
  const detail = detailQuery.data;

  if (detailQuery.isPending) {
    return (
      <div className="p-6">
        <Spinner />
      </div>
    );
  }
  if (detailQuery.isError || !detail) {
    return (
      <div className="space-y-3 p-6">
        <p className="text-sm text-red-400">{errorMessage(detailQuery.error, locale)}</p>
        <Link to="/library" className="text-sm text-accent hover:underline">
          {t("backToLibrary")}
        </Link>
      </div>
    );
  }

  const tracks = detail.tracks;

  function playAlbum() {
    playContext(tracks, 0, { type: "album", id: albumId });
  }

  function shufflePlay() {
    const ready = tracks.filter((track) => track.status === "ready");
    if (ready.length === 0) return;
    playContext(ready, Math.floor(Math.random() * ready.length), { type: "album", id: albumId });
    toggleShuffle();
  }

  const contextMatches = matchesContext(context, "album", albumId) && queueLength > 0;
  const shuffleActive = shuffle && contextMatches;

  function onShuffle() {
    if (contextMatches) toggleShuffle();
    else shufflePlay();
  }

  function playFromRow(_track: Track, index: number) {
    playContext(tracks, index, { type: "album", id: albumId });
  }

  return (
    <div className="space-y-6 p-6">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end">
        <Cover
          youtubeId={detail.cover_youtube_id ?? ""}
          hasCover={detail.cover_youtube_id !== null}
          size={600}
          className="h-[200px] w-[200px] shrink-0"
        />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-xs uppercase tracking-wide text-text-muted">{t("albumLabel")}</p>
          <h1 className="truncate text-3xl font-bold">{detail.title}</h1>
          <Link to={`/artists/${detail.artist.id}`} className="text-sm text-text-muted hover:underline">
            {detail.artist.name}
          </Link>
          <p className="text-sm text-text-muted">
            {detail.year !== null && `${detail.year} · `}
            {t("trackCount", { count: detail.track_count })} · {formatDuration(detail.duration_s)}
          </p>
          <div className="flex flex-wrap gap-2 pt-2">
            <Button
              variant="primary"
              disabled={!tracks.some((track) => track.status === "ready")}
              onClick={playAlbum}
            >
              <Play size={16} aria-hidden="true" />
              {t("play")}
            </Button>
            <Button
              variant="secondary"
              aria-pressed={shuffleActive}
              className={shuffleActive ? "text-accent" : ""}
              disabled={!tracks.some((track) => track.status === "ready")}
              onClick={onShuffle}
            >
              <Shuffle size={16} aria-hidden="true" />
              {t("shuffle")}
            </Button>
          </div>
        </div>
      </header>

      {tracks.length === 0 ? (
        <p className="text-sm text-text-muted">{t("noTracks")}</p>
      ) : (
        <TrackTable
          tracks={tracks}
          currentTrackId={currentTrackId}
          onPlay={playFromRow}
          showAlbum={false}
        />
      )}
    </div>
  );
}