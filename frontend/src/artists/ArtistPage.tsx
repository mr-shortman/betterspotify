/** Artist page (task 034, SPEC §6.2): header with play, rename and merge; rows of releases, then the tracks. */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { Merge, MoreHorizontal, Pencil, Search, User } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDuration } from "../lib/format";
import type { Album, ArtistDetail, Track } from "../lib/types";
import { AlbumCard } from "../albums/AlbumCard";
import { PlayActions } from "../player/PlayActions";
import { currentTrack, usePlayer } from "../player/store";
import { searchPath } from "../search/SearchField";
import { Cover } from "../tracks/Cover";
import { IconButton } from "../ui/Button";
import { DetailHeader } from "../ui/DetailHeader";
import { Menu, type MenuItem } from "../ui/Menu";
import { Row, rowCardClass } from "../ui/Row";
import { Spinner } from "../ui/Spinner";
import { TrackTable } from "../tracks/TrackTable";
import { MergeArtistDialog } from "./MergeArtistDialog";
import { RenameArtistDialog } from "./RenameArtistDialog";

const messages = defineMessages({
  en: {
    artistLabel: "Artist",
    trackCount: "{count} tracks",
    findMore: "More on YouTube Music",
    options: "Artist options",
    rename: "Rename",
    mergeInto: "Merge into…",
    albums: "Albums",
    singles: "Singles and single tracks",
    appearsOn: "Appears on",
    tracks: "Tracks",
    noTracks: "No tracks.",
    backToLibrary: "Back to library",
  },
  de: {
    artistLabel: "Künstler",
    trackCount: "{count} Titel",
    findMore: "Mehr auf YouTube Music",
    options: "Künstler-Optionen",
    rename: "Umbenennen",
    mergeInto: "Zusammenführen mit…",
    albums: "Alben",
    singles: "Singles und einzelne Titel",
    appearsOn: "Auch zu hören auf",
    tracks: "Titel",
    noTracks: "Keine Titel.",
    backToLibrary: "Zurück zur Bibliothek",
  },
});

/** Newest first; albums without a year last. */
function byYear(albums: Album[]): Album[] {
  return [...albums].sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title));
}

interface AlbumRowProps {
  title: string;
  albums: Album[];
  subtitle?: (album: Album) => string;
}

function AlbumRow({ title, albums, subtitle }: AlbumRowProps) {
  if (albums.length === 0) return null;
  return (
    <Row title={title}>
      {albums.map((album) => (
        <div key={album.id} className={rowCardClass}>
          <AlbumCard album={album} subtitle={subtitle?.(album)} />
        </div>
      ))}
    </Row>
  );
}

export function ArtistPage() {
  const { id } = useParams<{ id: string }>();
  const artistId = Number(id);
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const [renameOpen, setRenameOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const playContext = usePlayer((state) => state.playContext);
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
      <div className="page">
        <Spinner />
      </div>
    );
  }
  if (detailQuery.isError || !detail) {
    return (
      <div className="page">
        <p className="text-sm text-danger">{errorMessage(detailQuery.error, locale)}</p>
        <Link to="/library" className="text-sm text-accent hover:underline">
          {t("backToLibrary")}
        </Link>
      </div>
    );
  }

  const tracks = detail.tracks;
  const releases = byYear(detail.albums);
  const albums = releases.filter((album) => album.track_count > 1);
  const singles = releases.filter((album) => album.track_count <= 1);
  const coverId =
    [...albums, ...singles].find((album) => album.cover_youtube_id !== null)?.cover_youtube_id ??
    tracks.find((track) => track.has_cover)?.youtube_id ??
    null;

  function albumSubtitle(album: Album): string {
    const count = t("trackCount", { count: album.track_count });
    return album.year === null ? count : `${album.year} · ${count}`;
  }

  function playFromRow(_track: Track, index: number) {
    playContext(tracks, index, { type: "artist", id: artistId });
  }

  const menuItems: MenuItem[] = [
    { label: t("rename"), icon: <Pencil size={16} aria-hidden="true" />, onSelect: () => setRenameOpen(true) },
    { label: t("mergeInto"), icon: <Merge size={16} aria-hidden="true" />, onSelect: () => setMergeOpen(true) },
  ];

  return (
    <div className="page">
      <DetailHeader
        round
        cover={
          coverId === null ? (
            <div className="flex h-full w-full items-center justify-center bg-surface-hover" aria-hidden="true">
              <User size={72} />
            </div>
          ) : (
            <Cover youtubeId={coverId} hasCover size={600} className="h-full w-full rounded-none" />
          )
        }
        kind={t("artistLabel")}
        title={detail.name}
        actions={
          <>
            <PlayActions tracks={tracks} context={{ type: "artist", id: artistId }} />
            <Link to={searchPath(detail.name)} className="chip">
              <Search size={18} aria-hidden="true" />
              {t("findMore")}
            </Link>
            <Menu
              trigger={(props) => (
                <IconButton label={t("options")} variant="tonal" {...props}>
                  <MoreHorizontal size={20} aria-hidden="true" />
                </IconButton>
              )}
              items={menuItems}
            />
          </>
        }
      >
        {t("trackCount", { count: detail.track_count })} · {formatDuration(detail.duration_s)}
      </DetailHeader>

      <AlbumRow title={t("albums")} albums={albums} subtitle={albumSubtitle} />
      <AlbumRow title={t("singles")} albums={singles} subtitle={(album) => String(album.year ?? "")} />
      <AlbumRow title={t("appearsOn")} albums={byYear(detail.appears_on)} />

      <section className="space-y-3">
        <h2>{t("tracks")}</h2>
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