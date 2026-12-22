/** A YouTube Music album before the import (SPEC §3.9): track list, download of single songs or everything. */
import { useQuery } from "@tanstack/react-query";
import { Check, Download } from "lucide-react";
import { Link, useParams } from "react-router";
import { useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDuration } from "../lib/format";
import type { YtMusicAlbum } from "../lib/types";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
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
      <div className="p-6">
        <Spinner />
      </div>
    );
  }
  if (albumQuery.isError) {
    return (
      <div className="space-y-3 p-6">
        <p className="text-sm text-red-400">{errorMessage(albumQuery.error, locale)}</p>
        <Link to="/search?source=ytmusic" className="text-sm text-accent hover:underline">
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
    <div className="space-y-6 p-6">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end">
        <Thumbnail url={album.thumbnail_url} className="h-[200px] w-[200px] rounded" />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-xs uppercase tracking-wide text-text-muted">{t(`kind_${album.kind}`)} · YouTube Music</p>
          <h1 className="truncate text-3xl font-bold">{album.title}</h1>
          <p className="text-sm text-text-muted">{album.artists.join(", ")}</p>
          <p className="text-sm text-text-muted">
            {album.year !== null && `${album.year} · `}
            {t("trackCount", { count: album.tracks.length })} · {formatDuration(duration)}
          </p>
          <div className="pt-2">
            <Button
              variant="primary"
              disabled={complete || available.length === 0 || importAlbum.isPending}
              onClick={() => importAlbum.mutate(id, { onSuccess: showStarted })}
            >
              {complete ? <Check size={16} aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
              {complete ? t("inLibrary") : t("downloadAlbum")}
            </Button>
          </div>
          {importAlbum.isError && (
            <p className="text-sm text-red-400" role="alert">
              {errorMessage(importAlbum.error, locale)}
            </p>
          )}
        </div>
      </header>
      <SongList songs={album.tracks} numbered />
    </div>
  );
}
