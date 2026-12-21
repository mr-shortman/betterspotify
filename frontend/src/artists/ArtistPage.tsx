/** Artist page (task 034, SPEC §6.2): header with play, rename and merge; album grid and track list. */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { MoreHorizontal, Play, Pencil, Merge, Shuffle, User } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDuration } from "../lib/format";
import type { ArtistDetail, Track } from "../lib/types";
import { AlbumCard } from "../albums/AlbumCard";
import { matchesContext } from "../player/context";
import { currentTrack, usePlayer } from "../player/store";
import { Button, IconButton } from "../ui/Button";
import { Menu, type MenuItem } from "../ui/Menu";
import { Spinner } from "../ui/Spinner";
import { TrackTable } from "../tracks/TrackTable";
import { MergeArtistDialog } from "./MergeArtistDialog";
import { RenameArtistDialog } from "./RenameArtistDialog";

const messages = defineMessages({
  en: {
    artistLabel: "Artist",
    trackCount: "{count} tracks",
    play: "Play",
    shuffle: "Shuffle",
    options: "Artist options",
    rename: "Rename",
    mergeInto: "Merge into…",
    albums: "Albums",
    tracks: "Tracks",
    noAlbums: "No albums.",
    noTracks: "No tracks.",
    backToLibrary: "Back to library",
  },
  de: {
    artistLabel: "Künstler",
    trackCount: "{count} Titel",
    play: "Abspielen",
    shuffle: "Zufallswiedergabe",
    options: "Künstler-Optionen",
    rename: "Umbenennen",
    mergeInto: "Zusammenführen mit…",
    albums: "Alben",
    tracks: "Titel",
    noAlbums: "Keine Alben.",
    noTracks: "Keine Titel.",
    backToLibrary: "Zurück zur Bibliothek",
  },
});

const gridClass = "grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5";

export function ArtistPage() {
  const { id } = useParams<{ id: string }>();
  const artistId = Number(id);
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const [renameOpen, setRenameOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const playContext = usePlayer((state) => state.playContext);
  const toggleShuffle = usePlayer((state) => state.toggleShuffle);
  const shuffle = usePlayer((state) => state.shuffle);
  const context = usePlayer((state) => state.context);
  const queueLength = usePlayer((state) => state.queue.length);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);

  const detailQuery = useQuery({
    queryKey: ["artist", artistId],
    queryFn: () => api.get<ArtistDetail>(`/api/artists/${artistId}`),
  });
  const detail = detailQuery.data;

  /** After rename or merge: artist, album, track and search data may have changed (task 034). */
  function onChanged() {
    for (const queryKey of [["artists"], ["artist"], ["albums"], ["album"], ["tracks"], ["search"]]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }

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

  function playArtist() {
    playContext(tracks, 0, { type: "artist", id: artistId });
  }

  function shufflePlay() {
    const ready = tracks.filter((track) => track.status === "ready");
    if (ready.length === 0) return;
    playContext(ready, Math.floor(Math.random() * ready.length), { type: "artist", id: artistId });
    toggleShuffle();
  }

  const contextMatches = matchesContext(context, "artist", artistId) && queueLength > 0;
  const shuffleActive = shuffle && contextMatches;

  function onShuffle() {
    if (contextMatches) toggleShuffle();
    else shufflePlay();
  }

  function playFromRow(_track: Track, index: number) {
    playContext(tracks, index, { type: "artist", id: artistId });
  }

  const menuItems: MenuItem[] = [
    { label: t("rename"), icon: <Pencil size={16} aria-hidden="true" />, onSelect: () => setRenameOpen(true) },
    { label: t("mergeInto"), icon: <Merge size={16} aria-hidden="true" />, onSelect: () => setMergeOpen(true) },
  ];

  return (
    <div className="space-y-6 p-6">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end">
        <div
          className="flex h-48 w-48 items-center justify-center rounded-lg bg-surface-raised text-text-muted"
          aria-hidden="true"
        >
          <User size={72} />
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-xs uppercase tracking-wide text-text-muted">{t("artistLabel")}</p>
          <h1 className="truncate text-3xl font-bold">{detail.name}</h1>
          <p className="text-sm text-text-muted">
            {t("trackCount", { count: detail.track_count })} · {formatDuration(detail.duration_s)}
          </p>
          <div className="flex flex-wrap gap-2 pt-2">
            <Button
              variant="primary"
              disabled={!tracks.some((track) => track.status === "ready")}
              onClick={playArtist}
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
            <Menu
              trigger={(props) => (
                <IconButton label={t("options")} {...props}>
                  <MoreHorizontal size={16} aria-hidden="true" />
                </IconButton>
              )}
              items={menuItems}
            />
          </div>
        </div>
      </header>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t("albums")}</h2>
        {detail.albums.length === 0 ? (
          <p className="text-sm text-text-muted">{t("noAlbums")}</p>
        ) : (
          <div className={gridClass}>
            {detail.albums.map((album) => (
              <AlbumCard key={album.id} album={album} />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t("tracks")}</h2>
        {tracks.length === 0 ? (
          <p className="text-sm text-text-muted">{t("noTracks")}</p>
        ) : (
          <TrackTable tracks={tracks} currentTrackId={currentTrackId} onPlay={playFromRow} />
        )}
      </section>

      <RenameArtistDialog open={renameOpen} onClose={() => setRenameOpen(false)} artist={detail} onChanged={onChanged} />
      <MergeArtistDialog open={mergeOpen} onClose={() => setMergeOpen(false)} artist={detail} onChanged={onChanged} />
    </div>
  );
}