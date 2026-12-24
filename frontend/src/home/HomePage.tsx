/** Home page: the current track to go on with, shortcuts on phones, then the rows; empty rows stay hidden. */
import { useQuery } from "@tanstack/react-query";
import { Heart, Pause, Play, Search } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { ArtistLink } from "../artists/ArtistLink";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import type { HomeData, Playlist, Track } from "../lib/types";
import { useContextLabel } from "../player/contextLabel";
import { currentTrack, usePlayer } from "../player/store";
import { PlaylistCover } from "../playlists/PlaylistCover";
import { usePlaylistMenu } from "../playlists/PlaylistMenu";
import { Cover } from "../tracks/Cover";
import { coverId } from "../tracks/coverId";
import { Button } from "../ui/Button";
import { Logo } from "../ui/Logo";
import { Row } from "../ui/Row";
import { greetingKey } from "./greeting";
import { TrackCard } from "./TrackCard";
import { TrackLine } from "./TrackLine";

const messages = defineMessages({
  en: {
    morning: "Good morning",
    afternoon: "Good afternoon",
    evening: "Good evening",
    recentlyPlayed: "Recently played",
    recentlyAdded: "Recently added",
    rediscover: "Haven't heard in a while",
    all: "All",
    liked: "Liked songs",
    playingFrom: "Playing from {name}",
    playing: "Playing now",
    continueIn: "Continue in {name}",
    continue: "Continue listening",
    play: "Continue",
    pause: "Pause",
    welcomeTitle: "Nothing here yet",
    welcomeBody: "Search for your first album or paste a link from YouTube or Spotify.",
    findMusic: "Find music",
    offlineTitle: "Nothing on this device",
    offlineBody: "With a connection you can download playlists, albums and single tracks and hear them offline.",
  },
  de: {
    morning: "Guten Morgen",
    afternoon: "Guten Tag",
    evening: "Guten Abend",
    recentlyPlayed: "Zuletzt gehört",
    recentlyAdded: "Neu dazugekommen",
    rediscover: "Lange nicht gehört",
    all: "Alle",
    liked: "Lieblingssongs",
    playingFrom: "Läuft gerade aus {name}",
    playing: "Läuft gerade",
    continueIn: "Weiterhören in {name}",
    continue: "Weiterhören",
    play: "Weiterhören",
    pause: "Pause",
    welcomeTitle: "Hier ist noch Platz",
    welcomeBody: "Such dir dein erstes Album oder füge einen Link von YouTube oder Spotify ein.",
    findMusic: "Musik finden",
    offlineTitle: "Nichts auf diesem Gerät",
    offlineBody: "Mit Verbindung kannst du Playlists, Alben und einzelne Titel herunterladen und offline hören.",
  },
});

const RECENT_LINES = 6;
const SHORTCUTS = 5;

function Hero({ track }: { track: Track }) {
  const t = useT(messages);
  const name = useContextLabel();
  const isPlaying = usePlayer((state) => state.isPlaying);
  const toggle = usePlayer((state) => state.toggle);
  const line = isPlaying
    ? name === null
      ? t("playing")
      : t("playingFrom", { name })
    : name === null
      ? t("continue")
      : t("continueIn", { name });
  const Icon = isPlaying ? Pause : Play;
  return (
    <section className="hero hidden items-center gap-6 rounded-3xl p-5.5 md:flex">
      <Cover
        id={coverId(track)}
        size={600}
        className="size-40 shrink-0 rounded-2xl lg:size-44"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-text-muted">{line}</p>
        <p className="mt-1 line-clamp-2 text-4xl leading-tight font-semibold tracking-tight wrap-anywhere">{track.title}</p>
        <p className="mt-1 truncate text-text-muted">
          <ArtistLink artist={track.artist} />
          {track.album !== null && ` · ${track.album.title}`}
        </p>
        <Button variant="primary" size="lg" className="mt-4" onClick={toggle}>
          <Icon size={20} fill="currentColor" aria-hidden="true" />
          {isPlaying ? t("pause") : t("play")}
        </Button>
      </div>
    </section>
  );
}

const shortcutClass =
  "flex h-14 min-w-0 items-center gap-2.5 overflow-hidden rounded-2xl bg-surface-raised pr-2 text-sm font-medium";

function Shortcut({ playlist }: { playlist: Playlist }) {
  const { onContextMenu, menu } = usePlaylistMenu(playlist);
  return (
    <>
      <Link to={`/playlists/${playlist.id}`} className={shortcutClass} onContextMenu={onContextMenu}>
        <PlaylistCover playlist={playlist} size={120} className="size-14 shrink-0 rounded-none" />
        <span className="truncate">{playlist.name}</span>
      </Link>
      {menu}
    </>
  );
}

/** Two columns of playlists; only on phones, because wide windows have them in the sidebar. */
function Shortcuts({ playlists }: { playlists: HomeData["playlists"] }) {
  const t = useT(messages);
  return (
    <nav className="grid grid-cols-2 gap-2 md:hidden" aria-label="Playlists">
      <Link to="/library/liked" className={shortcutClass}>
        <span className="hero flex size-14 shrink-0 items-center justify-center">
          <Heart size={20} fill="currentColor" aria-hidden="true" />
        </span>
        <span className="truncate">{t("liked")}</span>
      </Link>
      {playlists.slice(0, SHORTCUTS).map((playlist) => (
        <Shortcut key={playlist.id} playlist={playlist} />
      ))}
    </nav>
  );
}

function HomeSkeleton() {
  return (
    <div className="animate-pulse space-y-7" role="status" aria-label="…">
      <div className="hidden h-52 rounded-3xl bg-surface-raised md:block" />
      <div className="flex gap-4 overflow-hidden">
        {[1, 2, 3, 4, 5, 6, 7].map((key) => (
          <div key={key} className="w-38 shrink-0 space-y-2.5">
            <div className="aspect-square rounded-2xl bg-surface-raised" />
            <div className="h-3.5 w-3/4 rounded-full bg-surface-raised" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function HomePage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const playContext = usePlayer((state) => state.playContext);
  const track = usePlayer(currentTrack);
  const home = useQuery({
    queryKey: ["home"],
    queryFn: () => api.get<HomeData>("/api/home"),
  });
  const online = useConnection((state) => state.online);
  const data = home.data;

  function playRow(tracks: Track[], index: number) {
    playContext(tracks, index, { type: "tracks", id: null });
  }

  function cards(tracks: Track[]) {
    return tracks.map((item, index) => (
      <TrackCard key={item.id} track={item} onPlay={() => playRow(tracks, index)} />
    ));
  }

  const empty =
    data !== undefined &&
    [data.recently_played, data.recently_added, data.playlists, data.rediscover].every((row) => row.length === 0);

  if (empty) {
    return (
      <div className="page mx-auto max-w-md pt-14! text-center">
        <Logo className="mx-auto h-20 w-20 text-accent" />
        <h1>{t(online ? "welcomeTitle" : "offlineTitle")}</h1>
        <p className="text-text-muted">{t(online ? "welcomeBody" : "offlineBody")}</p>
        {online && (
          <Button variant="primary" size="lg" onClick={() => navigate("/search")}>
            <Search size={20} aria-hidden="true" />
            {t("findMusic")}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="page">
      <h1 className={track ? "md:sr-only" : ""}>{t(greetingKey(new Date().getHours()))}</h1>
      {home.isError && (
        <p className="text-sm text-danger" role="alert">
          {errorMessage(home.error, locale)}
        </p>
      )}
      {track && <Hero track={track} />}
      {home.isPending && <HomeSkeleton />}
      {data && (
        <>
          <Shortcuts playlists={data.playlists} />
          {data.rediscover.length > 0 && <Row title={t("rediscover")}>{cards(data.rediscover)}</Row>}
          {data.recently_added.length > 0 && (
            <Row title={t("recentlyAdded")} all={{ to: "/library/tracks", label: t("all") }}>
              {cards(data.recently_added)}
            </Row>
          )}
          {data.recently_played.length > 0 && (
            <section>
              <h2 className="mb-2">{t("recentlyPlayed")}</h2>
              <ul className="grid grid-cols-1 gap-x-6 xl:grid-cols-2">
                {data.recently_played.slice(0, RECENT_LINES).map((item, index) => (
                  <TrackLine
                    key={item.id}
                    track={item}
                    onPlay={() => playRow(data.recently_played, index)}
                  />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
