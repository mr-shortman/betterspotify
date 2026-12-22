import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { useMe } from "../auth/useMe";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { HomeData, Track } from "../lib/types";
import { PlaylistCard } from "../playlists/PlaylistCard";
import { usePlayer } from "../player/store";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { greetingKey } from "./greeting";
import { Row } from "./Row";
import { TrackCard } from "./TrackCard";

const messages = defineMessages({
  en: {
    morning: "Good morning, {name}",
    afternoon: "Good afternoon, {name}",
    evening: "Good evening, {name}",
    recentlyPlayed: "Recently played",
    recentlyAdded: "Recently added",
    yourPlaylists: "Your playlists",
    rediscover: "Haven't heard in a while",
    welcomeTitle: "Welcome to BetterSpotify",
    welcomeBody: "Search on YouTube Music or paste a link to import your first music.",
    importMusic: "Import music",
  },
  de: {
    morning: "Guten Morgen, {name}",
    afternoon: "Guten Tag, {name}",
    evening: "Guten Abend, {name}",
    recentlyPlayed: "Zuletzt gehört",
    recentlyAdded: "Zuletzt hinzugefügt",
    yourPlaylists: "Deine Playlists",
    rediscover: "Lange nicht gehört",
    welcomeTitle: "Willkommen bei BetterSpotify",
    welcomeBody: "Suche auf YouTube Music oder füge einen Link ein, um deine erste Musik zu importieren.",
    importMusic: "Musik importieren",
  },
});

/** Home page (SPEC §6.2): greeting plus the four home rows; empty rows stay hidden, all empty shows a welcome card. */
export function HomePage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const playContext = usePlayer((state) => state.playContext);
  const home = useQuery({
    queryKey: ["home"],
    queryFn: () => api.get<HomeData>("/api/home"),
  });
  const me = useMe();

  function playRow(tracks: Track[], index: number) {
    playContext(tracks, index, { type: "tracks", id: null });
  }

  const data = home.data;
  const rows: {
    key: "recentlyPlayed" | "recentlyAdded" | "yourPlaylists" | "rediscover";
    empty: boolean;
    content: ReactNode;
  }[] = data
    ? [
        {
          key: "recentlyPlayed",
          empty: data.recently_played.length === 0,
          content: data.recently_played.map((track, index) => (
            <TrackCard key={track.id} track={track} onPlay={() => playRow(data.recently_played, index)} />
          )),
        },
        {
          key: "recentlyAdded",
          empty: data.recently_added.length === 0,
          content: data.recently_added.map((track, index) => (
            <TrackCard key={track.id} track={track} onPlay={() => playRow(data.recently_added, index)} />
          )),
        },
        {
          key: "yourPlaylists",
          empty: data.playlists.length === 0,
          content: data.playlists.map((playlist) => (
            <div key={playlist.id} className="shrink-0 snap-start">
              <PlaylistCard playlist={playlist} />
            </div>
          )),
        },
        {
          key: "rediscover",
          empty: data.rediscover.length === 0,
          content: data.rediscover.map((track, index) => (
            <TrackCard key={track.id} track={track} onPlay={() => playRow(data.rediscover, index)} />
          )),
        },
      ]
    : [];
  const allEmpty = data !== undefined && rows.every((row) => row.empty);

  return (
    <div className="space-y-8 p-6">
      <h1 className="text-2xl font-bold">{t(greetingKey(new Date().getHours()), { name: me.data?.username ?? "" })}</h1>
      {home.isError && (
        <p className="text-sm text-red-400" role="alert">
          {errorMessage(home.error, locale)}
        </p>
      )}
      {home.isPending && <Spinner />}
      {data !== undefined &&
        allEmpty && (
          <div className="rounded-lg bg-surface-raised p-6">
            <h2 className="text-lg font-semibold">{t("welcomeTitle")}</h2>
            <p className="mt-1 text-sm text-text-muted">{t("welcomeBody")}</p>
            <Button variant="primary" className="mt-4" onClick={() => navigate("/import")}>
              {t("importMusic")}
            </Button>
          </div>
        )}
      {data !== undefined &&
        rows.map(
          (row) =>
            !row.empty && (
              <Row key={row.key} title={t(row.key)}>
                {row.content}
              </Row>
            ),
        )}
    </div>
  );
}