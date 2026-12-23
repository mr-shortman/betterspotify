/** Regular YouTube videos on the search page, for what YouTube Music does not have. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check, ExternalLink, Plus, Scissors } from "lucide-react";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDuration } from "../lib/format";
import { youtubeWatchUrl } from "../lib/spotify";
import type { YoutubeVideo } from "../lib/types";
import { searchPath } from "../search/SearchField";
import { IconButton } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { useImportSong } from "../ytmusic/mutations";
import { Thumbnail } from "../ytmusic/Thumbnail";

const messages = defineMessages({
  en: {
    noResults: 'Nothing found on YouTube for "{q}"',
    download: "Download {title}",
    edit: "Choose title and times: {title}",
    openOnYoutube: "Open on YouTube: {title}",
    inLibrary: "In the library",
    started: "Download started: {title}",
  },
  de: {
    noResults: 'Auf YouTube nichts gefunden für "{q}"',
    download: "{title} herunterladen",
    edit: "Titel und Zeiten wählen: {title}",
    openOnYoutube: "Auf YouTube öffnen: {title}",
    inLibrary: "In der Bibliothek",
    started: "Download gestartet: {title}",
  },
});

const STALE_MS = 5 * 60_000;

function VideoRow({ video }: { video: YoutubeVideo }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const show = useToast((state) => state.show);
  const importSong = useImportSong();
  const { title } = video;

  return (
    <li className="rounded-2xl py-1 pr-1 hover:bg-surface-raised md:pl-2">
      <div className="flex items-center gap-3">
        <a
          href={youtubeWatchUrl(video.youtube_id)}
          target="_blank"
          rel="noreferrer"
          aria-label={t("openOnYoutube", { title })}
          title={t("openOnYoutube", { title })}
          className="group relative shrink-0 rounded-xl"
        >
          <Thumbnail url={video.thumbnail_url} className="h-11.5 w-20 rounded-xl max-sm:w-16" />
          <span className="absolute right-1 bottom-1 flex size-5 items-center justify-center rounded-full bg-surface text-text group-hover:bg-accent group-hover:text-on-accent">
            <ExternalLink size={12} aria-hidden="true" />
          </span>
        </a>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold" title={title}>
            {title}
          </div>
          <div className="truncate text-sm text-text-muted tabular-nums">
            {[formatDuration(video.duration_s), video.channel].filter((part) => part !== "").join(" · ")}
          </div>
        </div>
        <span className="flex shrink-0 items-center">
          <IconButton label={t("edit", { title })} onClick={() => navigate(searchPath(youtubeWatchUrl(video.youtube_id)))}>
            <Scissors size={18} aria-hidden="true" />
          </IconButton>
          <span className="flex size-11 items-center justify-center">
            {video.existing_track_id !== null ? (
              <Check size={20} className="text-accent" role="img" aria-label={t("inLibrary")} />
            ) : importSong.isPending ? (
              <Spinner />
            ) : (
              <IconButton
                variant="tonal"
                label={t("download", { title })}
                onClick={() => importSong.mutate(video.youtube_id, { onSuccess: () => show(t("started", { title })) })}
              >
                <Plus size={20} aria-hidden="true" />
              </IconButton>
            )}
          </span>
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

export function YoutubeResults({ query }: { query: string }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const search = useQuery({
    queryKey: ["youtube", "search", query],
    queryFn: () => api.get<YoutubeVideo[]>(`/api/youtube/search?q=${encodeURIComponent(query)}`),
    staleTime: STALE_MS,
    placeholderData: keepPreviousData,
  });

  if (search.isPending) return <Spinner />;
  if (search.isError) return <p className="text-sm text-danger">{errorMessage(search.error, locale)}</p>;
  if (search.data.length === 0) return <p className="text-text-muted">{t("noResults", { q: query })}</p>;
  return (
    <ul className="grid grid-cols-1 gap-x-6 xl:grid-cols-2">
      {search.data.map((video) => (
        <VideoRow key={video.youtube_id} video={video} />
      ))}
    </ul>
  );
}
