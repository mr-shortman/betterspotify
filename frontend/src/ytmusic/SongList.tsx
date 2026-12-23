import { Check, Plus } from "lucide-react";
import { useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { formatDuration } from "../lib/format";
import type { YtMusicTrack } from "../lib/types";
import { IconButton } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { ArtistNames } from "./ArtistNames";
import { messages } from "./messages";
import { useImportSong } from "./mutations";
import { Thumbnail } from "./Thumbnail";

function SongRow({ song, number }: { song: YtMusicTrack; number?: number }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const show = useToast((state) => state.show);
  const importSong = useImportSong();
  const { youtube_id: youtubeId } = song;
  const album = number === undefined ? song.album : null;

  return (
    <li className={`rounded-2xl py-1 pr-1 hover:bg-surface-raised md:pl-2 ${youtubeId === null ? "opacity-50" : ""}`}>
      <div className="flex items-center gap-3">
        {number === undefined ? (
          <Thumbnail url={song.thumbnail_url} className="size-11.5 rounded-xl" />
        ) : (
          <span className="w-7 shrink-0 text-center text-text-muted tabular-nums">{number}</span>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{song.title}</div>
          <div className="truncate text-sm text-text-muted">
            <ArtistNames of={song} />
            {song.artists.length > 0 && album && " · "}
            {album}
          </div>
        </div>
        <span className="shrink-0 text-sm text-text-muted tabular-nums">{formatDuration(song.duration_s)}</span>
        <span className="flex size-11 shrink-0 items-center justify-center">
          {youtubeId === null ? (
            <span className="sr-only">{t("unavailable")}</span>
          ) : song.existing_track_id !== null ? (
            <Check size={20} className="text-accent" role="img" aria-label={t("inLibrary")} />
          ) : importSong.isPending ? (
            <Spinner />
          ) : (
            <IconButton
              variant="tonal"
              label={t("downloadNamed", { title: song.title })}
              onClick={() =>
                importSong.mutate(youtubeId, {
                  onSuccess: () => show(t("songStarted", { title: song.title })),
                })
              }
            >
              <Plus size={20} aria-hidden="true" />
            </IconButton>
          )}
        </span>
      </div>
      {importSong.isError && (
        <p className="mt-1 text-xs text-danger" role="alert">
          {errorMessage(importSong.error, locale)}
        </p>
      )}
    </li>
  );
}

/** YouTube Music songs, each with a download button; `numbered` shows album positions instead of covers. */
export function SongList({ songs, numbered = false }: { songs: YtMusicTrack[]; numbered?: boolean }) {
  return (
    <ul className={numbered ? "" : "grid grid-cols-1 gap-x-6 xl:grid-cols-2"}>
      {songs.map((song, index) => (
        <SongRow key={song.youtube_id ?? `row-${index}`} song={song} number={numbered ? index + 1 : undefined} />
      ))}
    </ul>
  );
}
