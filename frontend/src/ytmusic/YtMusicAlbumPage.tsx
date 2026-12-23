/** A YouTube Music album before the import: track list, download of single songs or everything. */
import { useQuery } from "@tanstack/react-query";
import { ArrowDownToLine, Check } from "lucide-react";
import { Link, useParams } from "react-router";
import { useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { PrivateSwitch } from "../import/PrivateSwitch";
import { api } from "../lib/api";
import { formatDuration } from "../lib/format";
import type { YtMusicAlbum } from "../lib/types";
import { Button } from "../ui/Button";
import { DetailHeader } from "../ui/DetailHeader";
import { Spinner } from "../ui/Spinner";
import { ArtistNames } from "./ArtistNames";
import { messages } from "./messages";
import { useImportAlbum } from "./mutations";
import { SongList } from "./SongList";
import { Thumbnail } from "./Thumbnail";
import { useImportToast } from "./useImportToast";
import { YTMUSIC_STALE_MS } from "./YtMusicResults";

export function YtMusicAlbumPage() {
  const { id = "" } = useParams<{ id: string }>();
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const showStarted = useImportToast();
  const importAlbum = useImportAlbum();
  const albumQuery = useQuery({
    queryKey: ["ytmusic", "album", id],
    queryFn: () => api.get<YtMusicAlbum>(`/api/ytmusic/albums/${encodeURIComponent(id)}`),
    staleTime: YTMUSIC_STALE_MS,
  });

  if (albumQuery.isPending) {
    return (
      <div className="page">
        <Spinner />
      </div>
    );
  }
  if (albumQuery.isError) {
    return (
      <div className="page">
        <p className="text-sm text-danger">{errorMessage(albumQuery.error, locale)}</p>
        <Link to="/search" className="text-sm text-accent hover:underline">
          {t("backToSearch")}
        </Link>
      </div>
    );
  }

  const album = albumQuery.data;
  const available = album.tracks.filter((track) => track.youtube_id !== null);
  const complete = available.length > 0 && available.every((track) => track.existing_track_id !== null);
  const duration = available.reduce((sum, track) => sum + (track.duration_s ?? 0), 0);

  return (
    <div className="page">
      <DetailHeader
        cover={<Thumbnail url={album.thumbnail_url} className="h-full w-full" />}
        kind={`${t(`kind_${album.kind}`)} · YouTube Music`}
        title={album.title}
        actions={
          <>
            <Button
              variant="primary"
              size="lg"
              disabled={complete || available.length === 0 || importAlbum.isPending}
              onClick={() => importAlbum.mutate(id, { onSuccess: showStarted })}
            >
              {complete ? <Check size={20} aria-hidden="true" /> : <ArrowDownToLine size={20} aria-hidden="true" />}
              {complete ? t("inLibrary") : t("downloadAlbum")}
            </Button>
            {!complete && <PrivateSwitch />}
          </>
        }
      >
        <p>
          <ArtistNames of={album} />
        </p>
        <p>
          {album.year !== null && `${album.year} · `}
          {t("trackCount", { count: album.tracks.length })} · {formatDuration(duration)}
        </p>
      </DetailHeader>
      {importAlbum.isError && (
        <p className="text-sm text-danger" role="alert">
          {errorMessage(importAlbum.error, locale)}
        </p>
      )}
      <SongList songs={album.tracks} numbered />
    </div>
  );
}
