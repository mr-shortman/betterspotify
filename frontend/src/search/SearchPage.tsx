/** Search page: results of the library and of YouTube Music, YouTube or SoundCloud below each other; links show their preview. */
import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { AlbumCard } from "../albums/AlbumCard";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { LinkCards } from "../import/LinkCards";
import { PrivateSwitch } from "../import/PrivateSwitch";
import { useLinkImport } from "../import/useLinkImport";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import { looksLikeMusicLink } from "../lib/links";
import type { SearchResult } from "../lib/types";
import { useDebounced } from "../lib/useDebounced";
import { youtubeMusicPath } from "../lib/youtube";
import { currentTrack, usePlayer } from "../player/store";
import { PlaylistCard } from "../playlists/PlaylistCard";
import { TrackTable } from "../tracks/TrackTable";
import { Button } from "../ui/Button";
import { Chips } from "../ui/Chips";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { YtMusicResults } from "../ytmusic/YtMusicResults";
import { useRecentSearches } from "./recentSearches";
import { SearchBy } from "./SearchBy";
import { isBySound, searchPath } from "./SearchField";
import { SEARCH_SOURCES, useSearchSource } from "./searchSource";
import { SongResults } from "./SongResults";
import { SoundSearch } from "./SoundSearch";

const messages = defineMessages({
  en: {
    filter: "Show",
    all: "All",
    tracks: "Tracks",
    artists: "Artists",
    albums: "Albums",
    playlists: "Playlists",
    inLibrary: "In your library",
    onDevice: "On this device",
    noDownloads: 'Nothing downloaded for "{q}"',
    onlineOffline: "YouTube Music, YouTube and SoundCloud can only be searched with a connection.",
    source: "Search on",
    ytmusic: "YouTube Music",
    youtube: "YouTube",
    soundcloud: "SoundCloud",
    onYtMusic: "On YouTube Music",
    onYoutube: "On YouTube",
    onSoundcloud: "On SoundCloud",
    linkDetected: "Link detected",
    open: "Open",
    noResults: 'Nothing in your library for "{q}"',
    recent: "Recent searches",
    clear: "Clear",
    linksTitle: "Links work too",
    linksBody:
      "Paste a link from YouTube, YouTube Music, SoundCloud or a Spotify playlist. You see a preview before anything is downloaded.",
    started: "Added to the downloads",
  },
  de: {
    filter: "Anzeigen",
    all: "Alles",
    tracks: "Titel",
    artists: "Künstler",
    albums: "Alben",
    playlists: "Playlists",
    inLibrary: "In deiner Bibliothek",
    onDevice: "Auf diesem Gerät",
    noDownloads: "Nichts Heruntergeladenes zu „{q}“",
    onlineOffline: "YouTube Music, YouTube und SoundCloud lassen sich nur mit Verbindung durchsuchen.",
    source: "Suchen auf",
    ytmusic: "YouTube Music",
    youtube: "YouTube",
    soundcloud: "SoundCloud",
    onYtMusic: "Auf YouTube Music",
    onYoutube: "Auf YouTube",
    onSoundcloud: "Auf SoundCloud",
    linkDetected: "Link erkannt",
    open: "Öffnen",
    noResults: 'Nichts in deiner Bibliothek zu „{q}“',
    recent: "Zuletzt gesucht",
    clear: "Leeren",
    linksTitle: "Links gehen auch",
    linksBody:
      "Füge einen Link von YouTube, YouTube Music, SoundCloud oder einer Spotify-Playlist ein. Du siehst eine Vorschau, bevor etwas geladen wird.",
    started: "Zu den Downloads hinzugefügt",
  },
});

export type SearchFilter = "all" | "tracks" | "albums" | "artists" | "playlists";

/** The services are asked later than the library, because every search leaves the server. */
const ONLINE_DELAY_MS = 300;
/** A search counts as meant after this pause and is remembered. */
const REMEMBER_DELAY_MS = 1500;
const TRACKS_SHORT = 6;
const TRACKS_LONG = 20;

export function SearchPage() {
  const [searchParams] = useSearchParams();
  const query = (searchParams.get("q") ?? "").trim();
  if (looksLikeMusicLink(query)) return <LinkResult key={query} url={query} />;
  if (isBySound(searchParams)) return <SoundSearch query={query} />;
  if (query === "") return <SearchStart />;
  return <Results query={query} />;
}

function SearchStart() {
  const t = useT(messages);
  const navigate = useNavigate();
  const { entries, clear } = useRecentSearches();
  return (
    <div className="page">
      <SearchBy query="" bySound={false} />
      {entries.length > 0 && (
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2>{t("recent")}</h2>
            <button
              type="button"
              className="min-h-11 rounded-full px-2 text-sm text-text-muted hover:text-text"
              onClick={clear}
            >
              {t("clear")}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {entries.map((entry) => (
              <button
                key={entry}
                type="button"
                className="chip max-w-full"
                onClick={() => navigate(searchPath(entry), { replace: true })}
              >
                <span className="truncate">{entry}</span>
              </button>
            ))}
          </div>
        </section>
      )}
      <section className="card flex max-w-2xl gap-4">
        <Link2 size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
        <div>
          <h2 className="text-base!">{t("linksTitle")}</h2>
          <p className="mt-1 text-text-muted">{t("linksBody")}</p>
        </div>
      </section>
    </div>
  );
}

function LinkResult({ url }: { url: string }) {
  const t = useT(messages);
  const navigate = useNavigate();
  const show = useToast((state) => state.show);
  const musicPath = youtubeMusicPath(url);
  const links = useLinkImport(() => {
    show(t("started"));
    navigate("/import");
  });

  useEffect(() => {
    if (musicPath === null) void links.previewText(url);
    // One preview per link; the component is keyed by it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="page max-w-3xl">
      <h2 className="flex items-center gap-3">
        <Link2 size={22} aria-hidden="true" />
        {t("linkDetected")}
      </h2>
      {musicPath === null ? (
        <LinkCards links={links} />
      ) : (
        <Button variant="primary" size="lg" onClick={() => navigate(musicPath)}>
          {t("open")}
        </Button>
      )}
    </div>
  );
}

function Results({ query }: { query: string }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [filter, setFilter] = useState<SearchFilter>("all");
  const playContext = usePlayer((state) => state.playContext);
  const currentTrackId = usePlayer((state) => currentTrack(state)?.id ?? null);
  const onlineQuery = useDebounced(query, ONLINE_DELAY_MS);
  const { source, setSource } = useSearchSource();
  // The others only find songs: albums and artists always come from YouTube Music.
  const hasSongs = filter === "all" || filter === "tracks";
  const asked = hasSongs ? source : "ytmusic";
  const onlineTitle = t(({ ytmusic: "onYtMusic", youtube: "onYoutube", soundcloud: "onSoundcloud" } as const)[asked]);
  const remember = useRecentSearches((state) => state.add);

  useEffect(() => {
    const timer = window.setTimeout(() => remember(query), REMEMBER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query, remember]);

  const search = useQuery({
    queryKey: ["search", query],
    queryFn: () => api.get<SearchResult>(`/api/search?q=${encodeURIComponent(query)}`),
    placeholderData: keepPreviousData,
  });

  const online = useConnection((state) => state.online);
  const libraryTitle = t(online ? "inLibrary" : "onDevice");
  const shows = (kind: SearchFilter) => filter === "all" || filter === kind;
  const result = search.data;
  const tracks = shows("tracks") ? (result?.tracks ?? []).slice(0, filter === "all" ? TRACKS_SHORT : TRACKS_LONG) : [];
  const artists = shows("artists") ? (result?.artists ?? []) : [];
  const albums = shows("albums") ? (result?.albums ?? []) : [];
  const playlists = shows("playlists") ? (result?.playlists ?? []) : [];
  const empty = tracks.length + artists.length + albums.length + playlists.length === 0;

  return (
    <div className="page">
      <SearchBy query={query} bySound={false} />
      <Chips
        label={t("filter")}
        value={filter}
        onChange={setFilter}
        options={(["all", "tracks", "albums", "artists", "playlists"] as const).map((value) => ({
          value,
          label: t(value),
        }))}
      />

      <section className="space-y-5" aria-label={libraryTitle}>
        <h2>{libraryTitle}</h2>
        {search.isPending && <Spinner />}
        {search.isError && <p className="text-sm text-danger">{errorMessage(search.error, locale)}</p>}
        {result && empty && <p className="text-text-muted">{t(online ? "noResults" : "noDownloads", { q: query })}</p>}
        {tracks.length > 0 && (
          <TrackTable
            tracks={tracks}
            onPlay={(_track, index) => playContext(tracks, index, { type: "search", id: null })}
            currentTrackId={currentTrackId}
            showAdded={false}
          />
        )}
        {artists.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {artists.map((artist) => (
              <Link key={artist.id} to={`/artists/${artist.id}`} className="chip max-w-full pl-1.5!">
                <span
                  aria-hidden="true"
                  className="hero flex size-8 items-center justify-center rounded-full uppercase"
                >
                  {artist.name.slice(0, 1)}
                </span>
                <span className="truncate">{artist.name}</span>
              </Link>
            ))}
          </div>
        )}
        {albums.length + playlists.length > 0 && (
          <div className="cover-grid">
            {albums.map((album) => (
              <AlbumCard key={`album-${album.id}`} album={album} />
            ))}
            {playlists.map((playlist) => (
              <PlaylistCard key={`playlist-${playlist.id}`} playlist={playlist} />
            ))}
          </div>
        )}
      </section>

      {!online && filter !== "playlists" && <p className="text-sm text-text-muted">{t("onlineOffline")}</p>}
      {online && filter !== "playlists" && (
        <section className="space-y-5" aria-label={onlineTitle}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2>{onlineTitle}</h2>
            <PrivateSwitch />
          </div>
          {hasSongs && (
            <Chips
              label={t("source")}
              value={source}
              onChange={setSource}
              options={SEARCH_SOURCES.map((value) => ({ value, label: t(value) }))}
            />
          )}
          {asked === "ytmusic" ? (
            <YtMusicResults query={onlineQuery} filter={filter} />
          ) : (
            <SongResults key={asked} source={asked} query={onlineQuery} />
          )}
        </section>
      )}
    </div>
  );
}
