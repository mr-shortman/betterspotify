import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { AlbumCard } from "../albums/AlbumCard";
import { defineMessages, useLocale, useT, type Translate } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { SearchResult } from "../lib/types";
import { looksLikeYoutubeUrl, youtubeMusicPath } from "../lib/youtube";
import { PlaylistCard } from "../playlists/PlaylistCard";
import { currentTrack, usePlayer } from "../player/store";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { TrackTable } from "../tracks/TrackTable";
import { YtMusicResults } from "../ytmusic/YtMusicResults";

const messages = defineMessages({
  en: {
    label: "Search",
    placeholder: "Search tracks, artists, albums and playlists",
    tracks: "Tracks",
    artists: "Artists",
    albums: "Albums",
    playlists: "Playlists",
    youtubeDetected: "YouTube link detected",
    kindVideo: "Video",
    kindPlaylist: "Playlist",
    kindNeedsChoice: "Video or playlist",
    import: "Import",
    open: "Open",
    noResults: 'No results for "{q}"',
    source: "Where to search",
    sourceLibrary: "Library",
    musicPlaceholder: "Search songs, albums and artists on YouTube Music",
  },
  de: {
    label: "Suche",
    placeholder: "Titel, Künstler, Alben und Playlists durchsuchen",
    tracks: "Titel",
    artists: "Künstler",
    albums: "Alben",
    playlists: "Playlists",
    youtubeDetected: "YouTube-Link erkannt",
    kindVideo: "Video",
    kindPlaylist: "Playlist",
    kindNeedsChoice: "Video oder Playlist",
    import: "Importieren",
    open: "Öffnen",
    noResults: 'Keine Ergebnisse für "{q}"',
    source: "Wo gesucht wird",
    sourceLibrary: "Bibliothek",
    musicPlaceholder: "Songs, Alben und Künstler auf YouTube Music suchen",
  },
});

type Source = "library" | "ytmusic";

/** Typing pause before a search; longer for YouTube Music, where every search leaves the server. */
const DEBOUNCE_MS: Record<Source, number> = { library: 200, ytmusic: 500 };

function searchUrlParams(query: string, source: Source): Record<string, string> {
  return { ...(query ? { q: query } : {}), ...(source === "ytmusic" ? { source } : {}) };
}

type YoutubeKind = NonNullable<SearchResult["youtube"]>["kind"];

function kindLabel(t: Translate<(typeof messages)["en"]>, kind: YoutubeKind): string {
  if (kind === "video") return t("kindVideo");
  if (kind === "playlist") return t("kindPlaylist");
  return t("kindNeedsChoice");
}

/** Search page (SPEC §6.2): debounced instant search over the library or YouTube Music, with YouTube link detection. */
export function SearchPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlQuery = searchParams.get("q") ?? "";
  const source: Source = searchParams.get("source") === "ytmusic" ? "ytmusic" : "library";
  const musicPath = youtubeMusicPath(urlQuery);
  const onYtMusic = source === "ytmusic" && !looksLikeYoutubeUrl(urlQuery);
  const [input, setInput] = useState(urlQuery);
  const playContext = usePlayer((state) => state.playContext);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);

  useEffect(() => {
    setInput(urlQuery);
  }, [urlQuery]);

  useEffect(() => {
    if (input === urlQuery) return;
    const timer = window.setTimeout(() => {
      setSearchParams(searchUrlParams(input, source), { replace: true });
    }, DEBOUNCE_MS[source]);
    return () => window.clearTimeout(timer);
  }, [input, urlQuery, source, setSearchParams]);

  const query = useQuery({
    queryKey: ["search", urlQuery],
    queryFn: () => api.get<SearchResult>(`/api/search?q=${encodeURIComponent(urlQuery)}`),
    enabled: urlQuery.trim().length > 0 && !onYtMusic,
    placeholderData: keepPreviousData,
  });

  const result = urlQuery.trim() && !onYtMusic ? query.data : undefined;
  const tracks = result?.tracks.slice(0, 20) ?? [];
  const hasResults =
    result !== undefined &&
    result.youtube !== null &&
    result.youtube !== undefined
      ? true
      : result !== undefined &&
        (result.tracks.length > 0 || result.artists.length > 0 || result.albums.length > 0 || result.playlists.length > 0);
  const showNoResults = musicPath === null && urlQuery.trim().length > 0 && !query.isPending && !query.isError && result !== undefined && !hasResults;

  return (
    <div className="space-y-6 p-6">
      <input
        id="search-input"
        type="search"
        autoFocus
        value={input}
        aria-label={t("label")}
        placeholder={t(source === "ytmusic" ? "musicPlaceholder" : "placeholder")}
        onChange={(event) => setInput(event.target.value)}
        className="w-full max-w-md rounded border border-surface-hover bg-surface-raised px-3 py-2"
      />

      <div role="group" aria-label={t("source")} className="inline-flex rounded-md bg-surface-raised p-1">
        {(["library", "ytmusic"] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={source === value}
            onClick={() => setSearchParams(searchUrlParams(input, value), { replace: true })}
            className={`rounded px-3 py-1.5 text-sm font-medium transition-colors ${
              source === value ? "bg-surface-hover text-text" : "text-text-muted hover:text-text"
            }`}
          >
            {value === "library" ? t("sourceLibrary") : "YouTube Music"}
          </button>
        ))}
      </div>

      {onYtMusic && urlQuery.trim().length > 0 && <YtMusicResults query={urlQuery.trim()} />}

      {!onYtMusic && query.isPending && urlQuery.trim().length > 0 && <Spinner />}
      {!onYtMusic && query.isError && <p className="text-sm text-red-400">{errorMessage(query.error, locale)}</p>}

      {(result?.youtube || musicPath !== null) && (
        <div className="max-w-md rounded-lg bg-surface-raised p-4">
          <div className="font-medium">{t("youtubeDetected")}</div>
          <div className="mt-1 text-sm text-text-muted">
            {result?.youtube ? kindLabel(t, result.youtube.kind) : "YouTube Music"}
          </div>
          <Button
            variant="primary"
            size="sm"
            className="mt-3"
            onClick={() => navigate(musicPath ?? `/import?url=${encodeURIComponent(urlQuery)}`)}
          >
            {t(musicPath === null ? "import" : "open")}
          </Button>
        </div>
      )}

      {tracks.length > 0 && (
        <section>
          <h2 className="mb-2 text-lg font-semibold">{t("tracks")}</h2>
          <TrackTable
            tracks={tracks}
            onPlay={(_track, index) => playContext(tracks, index, { type: "search", id: null })}
            currentTrackId={currentTrackId}
          />
        </section>
      )}

      {result && result.artists.length > 0 && (
        <section>
          <h2 className="mb-2 text-lg font-semibold">{t("artists")}</h2>
          <div className="flex flex-wrap gap-2">
            {result.artists.map((artist) => (
              <Link
                key={artist.id}
                to={`/artists/${artist.id}`}
                className="rounded-full bg-surface-raised px-3 py-1.5 text-sm transition-colors hover:bg-surface-hover"
              >
                {artist.name}
              </Link>
            ))}
          </div>
        </section>
      )}

      {result && result.albums.length > 0 && (
        <section>
          <h2 className="mb-2 text-lg font-semibold">{t("albums")}</h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            {result.albums.map((album) => (
              <AlbumCard key={album.id} album={album} />
            ))}
          </div>
        </section>
      )}

      {result && result.playlists.length > 0 && (
        <section>
          <h2 className="mb-2 text-lg font-semibold">{t("playlists")}</h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            {result.playlists.map((playlist) => (
              <PlaylistCard key={playlist.id} playlist={playlist} />
            ))}
          </div>
        </section>
      )}

      {showNoResults && <p className="text-text-muted">{t("noResults", { q: urlQuery })}</p>}
    </div>
  );
}