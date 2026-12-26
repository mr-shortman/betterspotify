/** Videos of regular YouTube or songs of SoundCloud on the search page, for what YouTube Music does not have. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check, ExternalLink, Plus, Scissors } from "lucide-react";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDuration } from "../lib/format";
import { youtubeWatchUrl } from "../lib/spotify";
import type { SoundcloudTrack, YoutubeVideo } from "../lib/types";
import { IconButton } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { useImportLink } from "../ytmusic/mutations";
import { Thumbnail } from "../ytmusic/Thumbnail";
import { searchPath } from "./SearchField";

const messages = defineMessages({
  en: {
    noResults: 'Nothing found on {service} for "{q}"',
    protectedHint: "Many official songs are missing here, because SoundCloud only plays them in its own app.",
    download: "Download {title}",
    edit: "Choose title and times: {title}",
    openPage: "Open on {service}: {title}",
    inLibrary: "In the library",
    started: "Download started: {title}",
  },
  de: {
    noResults: 'Auf {service} nichts gefunden für "{q}"',
    protectedHint: "Viele offizielle Songs fehlen hier, weil SoundCloud sie nur in der eigenen App abspielt.",
    download: "{title} herunterladen",
    edit: "Titel und Zeiten wählen: {title}",
    openPage: "Auf {service} öffnen: {title}",
    inLibrary: "In der Bibliothek",
    started: "Download gestartet: {title}",
  },
});

const STALE_MS = 5 * 60_000;

const SERVICES = { youtube: "YouTube", soundcloud: "SoundCloud" };

type Source = keyof typeof SERVICES;

/** Both services find the same, only the links differ. */
async function searchSongs(source: Source, query: string): Promise<SoundcloudTrack[]> {
  const path = `/api/${source}/search?q=${encodeURIComponent(query)}`;
  if (source === "soundcloud") return api.get<SoundcloudTrack[]>(path);
  const videos = await api.get<YoutubeVideo[]>(path);
  return videos.map((video) => ({ ...video, url: youtubeWatchUrl(video.youtube_id) }));
}

function SongRow({ song, source }: { song: SoundcloudTrack; source: Source }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const show = useToast((state) => state.show);
  const importSong = useImportLink();
  const { title, url } = song;
  const pageLabel = t("openPage", { service: SERVICES[source], title });

  return (
    <li className="rounded-2xl py-1 pr-1 hover:bg-surface-raised md:pl-2">
      <div className="flex items-center gap-3">
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          aria-label={pageLabel}
          title={pageLabel}
          className="group relative shrink-0 rounded-xl"
        >
          <Thumbnail
            url={song.thumbnail_url}
            className={`h-11.5 rounded-xl ${source === "youtube" ? "w-20 max-sm:w-16" : "w-11.5"}`}
          />
          <span className="absolute right-1 bottom-1 flex size-5 items-center justify-center rounded-full bg-surface text-text group-hover:bg-accent group-hover:text-on-accent">
            <ExternalLink size={12} aria-hidden="true" />
          </span>
        </a>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold" title={title}>
            {title}
          </div>
          <div className="truncate text-sm text-text-muted tabular-nums">
            {[formatDuration(song.duration_s), song.channel].filter((part) => part !== "").join(" · ")}
          </div>
        </div>
        <span className="flex shrink-0 items-center">
          <IconButton label={t("edit", { title })} onClick={() => navigate(searchPath(url))}>
            <Scissors size={18} aria-hidden="true" />
          </IconButton>
          <span className="flex size-11 items-center justify-center">
            {song.existing_track_id !== null ? (
              <Check size={20} className="text-accent" role="img" aria-label={t("inLibrary")} />
            ) : importSong.isPending ? (
              <Spinner />
            ) : (
              <IconButton
                variant="tonal"
                label={t("download", { title })}
                onClick={() => importSong.mutate(url, { onSuccess: () => show(t("started", { title })) })}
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

export function SongResults({ source, query }: { source: Source; query: string }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const search = useQuery({
    queryKey: [source, "search", query],
    queryFn: () => searchSongs(source, query),
    staleTime: STALE_MS,
    placeholderData: keepPreviousData,
  });

  if (search.isPending) return <Spinner />;
  if (search.isError) return <p className="text-sm text-danger">{errorMessage(search.error, locale)}</p>;
  return (
    <>
      {search.data.length === 0 ? (
        <p className="text-text-muted">{t("noResults", { service: SERVICES[source], q: query })}</p>
      ) : (
        <ul className="grid grid-cols-1 gap-x-6 xl:grid-cols-2">
          {search.data.map((song) => (
            <SongRow key={song.url} song={song} source={source} />
          ))}
        </ul>
      )}
      {source === "soundcloud" && <p className="text-sm text-text-muted">{t("protectedHint")}</p>}
    </>
  );
}
