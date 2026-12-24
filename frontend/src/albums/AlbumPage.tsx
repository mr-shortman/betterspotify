/** Album page: cover, info and the track list without the album column. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { Image, Search } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import { formatDuration } from "../lib/format";
import type { AlbumDetail, Track } from "../lib/types";
import { DownloadButton } from "../offline/DownloadButton";
import { PlayActions } from "../player/PlayActions";
import { currentTrack, usePlayer } from "../player/store";
import { searchPath } from "../search/SearchField";
import { DetailHeader } from "../ui/DetailHeader";
import { Cover } from "../tracks/Cover";
import { CoverDialog } from "../tracks/CoverDialog";
import { Spinner } from "../ui/Spinner";
import { TrackTable } from "../tracks/TrackTable";
import { FavoriteButton } from "./FavoriteButton";

const messages = defineMessages({
  en: {
    albumLabel: "Album",
    trackCount: "{count} tracks",
    changeCover: "Change cover",
    findMore: "More of it on YouTube Music",
    noTracks: "No tracks.",
    backToLibrary: "Back to library",
  },
  de: {
    albumLabel: "Album",
    trackCount: "{count} Titel",
    changeCover: "Cover ändern",
    findMore: "Mehr davon auf YouTube Music",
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
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);

  const online = useConnection((state) => state.online);
  const [coverOpen, setCoverOpen] = useState(false);

  const detailQuery = useQuery({
    queryKey: ["album", albumId],
    queryFn: () => api.get<AlbumDetail>(`/api/albums/${albumId}`),
  });
  const detail = detailQuery.data;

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

  function playFromRow(_track: Track, index: number) {
    playContext(tracks, index, { type: "album", id: albumId });
  }

  return (
    <div className="page">
      <DetailHeader
        cover={
          <Cover
            id={detail.cover_youtube_id}
            size={600}
            className="h-full w-full rounded-none"
          />
        }
        kind={t("albumLabel")}
        title={detail.title}
        actions={
          <>
            <PlayActions tracks={tracks} context={{ type: "album", id: albumId }} />
            <DownloadButton source={{ key: `album:${albumId}`, type: "album", id: albumId, name: detail.title, tracks }} />
            <FavoriteButton album={detail} />
            <Link to={searchPath(`${detail.artist.name} ${detail.title}`)} className="chip">
              <Search size={18} aria-hidden="true" />
              {t("findMore")}
            </Link>
            {tracks[0] && (
              <button type="button" className="chip" disabled={!online} onClick={() => setCoverOpen(true)}>
                <Image size={18} aria-hidden="true" />
                {t("changeCover")}
              </button>
            )}
          </>
        }
      >
        <Link to={`/artists/${detail.artist.id}`} className="font-medium text-text hover:underline">
          {detail.artist.name}
        </Link>
        <p>
          {detail.year !== null && `${detail.year} · `}
          {t("trackCount", { count: detail.track_count })} · {formatDuration(detail.duration_s)}
        </p>
      </DetailHeader>
      {tracks[0] && (
        <CoverDialog open={coverOpen} onClose={() => setCoverOpen(false)} track={tracks[0]} album={detail} />
      )}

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