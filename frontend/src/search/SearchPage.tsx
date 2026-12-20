import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { AlbumCard } from "../albums/AlbumCard";
import { defineMessages, useLocale, useT, type Translate } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { SearchResult } from "../lib/types";
import { PlaylistCard } from "../playlists/PlaylistCard";
import { currentTrack, usePlayer } from "../player/store";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { TrackTable } from "../tracks/TrackTable";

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
    noResults: 'No results for "{q}"',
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
    noResults: 'Keine Ergebnisse für "{q}"',
  },
});

type YoutubeKind = NonNullable<SearchResult["youtube"]>["kind"];

function kindLabel(t: Translate<(typeof messages)["en"]>, kind: YoutubeKind): string {
  if (kind === "video") return t("kindVideo");
  if (kind === "playlist") return t("kindPlaylist");
  return t("kindNeedsChoice");
}

/** Search page (SPEC §6.2): debounced instant search over all content, with YouTube link detection. */
export function SearchPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlQuery = searchParams.get("q") ?? "";
  const [input, setInput] = useState(urlQuery);
  const playContext = usePlayer((state) => state.playContext);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);

  useEffect(() => {
    setInput(urlQuery);
  }, [urlQuery]);

  useEffect(() => {
    if (input === urlQuery) return;
    const timer = window.setTimeout(() => {
      setSearchParams(input ? { q: input } : {}, { replace: true });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [input, urlQuery, setSearchParams]);

  const query = useQuery({
    queryKey: ["search", urlQuery],
    queryFn: () => api.get<SearchResult>(`/api/search?q=${encodeURIComponent(urlQuery)}`),
    enabled: urlQuery.trim().length > 0,
    placeholderData: keepPreviousData,
  });

  const result = urlQuery.trim() ? query.data : undefined;
  const tracks = result?.tracks.slice(0, 20) ?? [];
  const hasResults =
    result !== undefined &&
    result.youtube !== null &&
    result.youtube !== undefined
      ? true
      : result !== undefined &&
        (result.tracks.length > 0 || result.artists.length > 0 || result.albums.length > 0 || result.playlists.length > 0);
  const showNoResults = urlQuery.trim().length > 0 && !query.isPending && !query.isError && result !== undefined && !hasResults;

  return (
    <div className="space-y-6 p-6">
      <input
        id="search-input"
        type="search"
        autoFocus
        value={input}
        aria-label={t("label")}
        placeholder={t("placeholder")}
        onChange={(event) => setInput(event.target.value)}
        className="w-full max-w-md rounded border border-surface-hover bg-surface-raised px-3 py-2"
      />

      {query.isPending && urlQuery.trim().length > 0 && <Spinner />}
      {query.isError && <p className="text-sm text-red-400">{errorMessage(query.error, locale)}</p>}

      {result?.youtube && (
        <div className="max-w-md rounded-lg bg-surface-raised p-4">
          <div className="font-medium">{t("youtubeDetected")}</div>
          <div className="mt-1 text-sm text-text-muted">{kindLabel(t, result.youtube.kind)}</div>
          <Button
            variant="primary"
            size="sm"
            className="mt-3"
            onClick={() => navigate(`/import?url=${encodeURIComponent(urlQuery)}`)}
          >
            {t("import")}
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