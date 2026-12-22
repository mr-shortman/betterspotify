import { Check, Download } from "lucide-react";
import { useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { formatDuration } from "../lib/format";
import type { YtMusicTrack } from "../lib/types";
import { IconButton } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { messages } from "./messages";
import { useImportSong } from "./mutations";
import { Thumbnail } from "./Thumbnail";

function SongRow({ song, number }: { song: YtMusicTrack; number?: number }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const show = useToast((state) => state.show);
  const importSong = useImportSong();
  const { youtube_id: youtubeId } = song;
  const subtitle = [song.artists.join(", "), number === undefined ? song.album : null].filter(Boolean).join(" · ");

  return (
    <li className={`rounded-md px-2 py-1.5 hover:bg-surface-raised ${youtubeId === null ? "opacity-50" : ""}`}>
      <div className="flex items-center gap-3">
        {number === undefined ? (
          <Thumbnail url={song.thumbnail_url} className="h-10 w-10 rounded" />
        ) : (
          <span className="w-6 shrink-0 text-right text-sm text-text-muted">{number}</span>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{song.title}</div>
          <div className="truncate text-xs text-text-muted">{subtitle}</div>
        </div>
        <span className="shrink-0 text-xs text-text-muted">{formatDuration(song.duration_s)}</span>
        <span className="flex w-9 shrink-0 justify-center">
          {youtubeId === null ? (
            <span className="sr-only">{t("unavailable")}</span>
          ) : song.existing_track_id !== null ? (
            <Check size={18} className="text-accent" role="img" aria-label={t("inLibrary")} />
          ) : importSong.isPending ? (
            <Spinner />
          ) : (
            <IconButton
              label={t("downloadNamed", { title: song.title })}
              onClick={() =>
                importSong.mutate(youtubeId, {
                  onSuccess: () => show(t("songStarted", { title: song.title })),
                })
              }
            >
              <Download size={18} aria-hidden="true" />
            </IconButton>
          )}
        </span>
      </div>
      {importSong.isError && (
        <p className="mt-1 text-xs text-red-400" role="alert">
          {errorMessage(importSong.error, locale)}
        </p>
      )}
    </li>
  );
}

/** YouTube Music songs, each with a download button; `numbered` shows album positions instead of covers. */
export function SongList({ songs, numbered = false }: { songs: YtMusicTrack[]; numbered?: boolean }) {
  return (
    <ul>
      {songs.map((song, index) => (
        <SongRow key={song.youtube_id ?? `row-${index}`} song={song} number={numbered ? index + 1 : undefined} />
      ))}
    </ul>
  );
}
