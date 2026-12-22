import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleArrowDown, Heart } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { filterByText } from "../lib/text";
import type { Playlist } from "../lib/types";
import { PlaylistCard } from "../playlists/PlaylistCard";
import { offlineSupported } from "../offline/files";
import { useOffline } from "../offline/store";
import { CoverLink } from "../ui/CoverCard";
import { Spinner } from "../ui/Spinner";
import { ListTools } from "./ListTools";

const messages = defineMessages({
  en: {
    liked: "Liked songs",
    likedHint: "Filled by your likes",
    downloaded: "On this device",
    sharedByOthers: "Shared by others",
    empty: "No playlists yet.",
    noMatches: "No matches.",
  },
  de: {
    liked: "Lieblingssongs",
    likedHint: "Aus deinen Likes",
    downloaded: "Auf diesem Gerät",
    sharedByOthers: "Von anderen geteilt",
    empty: "Noch keine Playlists.",
    noMatches: "Keine Treffer.",
  },
});

/** Library "Playlists" tab: liked songs, own and followed playlists, and those others share. */
export function PlaylistsTab() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [filter, setFilter] = useState("");
  const [onlyDownloaded, setOnlyDownloaded] = useState(false);
  const sources = useOffline((state) => state.sources);

  const library = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
  });
  const discover = useQuery({
    queryKey: ["playlists", "discover"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=discover"),
  });

  const isDownloaded = (key: string) => sources.some((source) => source.key === key);
  // All sections together, so that a typo match in one does not stand next to an exact match in another.
  const names = [t("liked"), ...[...(library.data ?? []), ...(discover.data ?? [])].map((playlist) => playlist.name)];
  const matching = new Set(filterByText(names, filter, (name) => [name]));
  const libraryPlaylists = (library.data ?? []).filter(
    (playlist) => matching.has(playlist.name) && (!onlyDownloaded || isDownloaded(`playlist:${playlist.id}`)),
  );
  const showLiked = matching.has(t("liked")) && (!onlyDownloaded || isDownloaded("liked"));
  const discoverPlaylists = (discover.data ?? []).filter((playlist) => matching.has(playlist.name));
  const hasDiscover = !onlyDownloaded && (discover.data?.length ?? 0) > 0;

  return (
    <div className="space-y-6">
      <ListTools filter={filter} onFilter={setFilter}>
        {offlineSupported() && (
          <button
            type="button"
            className="chip"
            aria-pressed={onlyDownloaded}
            onClick={() => setOnlyDownloaded((value) => !value)}
          >
            <CircleArrowDown size={18} aria-hidden="true" />
            {t("downloaded")}
          </button>
        )}
      </ListTools>

      {library.isPending && <Spinner />}
      {library.isError && <p className="text-sm text-danger">{errorMessage(library.error, locale)}</p>}
      {library.data && libraryPlaylists.length === 0 && (filter === "" || !showLiked) && (
        <p className="text-text-muted">{filter === "" && !onlyDownloaded ? t("empty") : t("noMatches")}</p>
      )}
      {library.data && (showLiked || libraryPlaylists.length > 0) && (
        <div className="cover-grid">
          {showLiked && (
            <CoverLink
              to="/library/liked"
              cover={
                <span className="flex h-full w-full items-center justify-center bg-accent text-on-accent">
                  <Heart size={56} fill="currentColor" aria-hidden="true" />
                </span>
              }
              title={t("liked")}
              subtitle={t("likedHint")}
            />
          )}
          {libraryPlaylists.map((playlist) => (
            <PlaylistCard key={playlist.id} playlist={playlist} />
          ))}
        </div>
      )}

      {hasDiscover && (
        <section>
          <h2 className="mb-3">{t("sharedByOthers")}</h2>
          {discoverPlaylists.length === 0 ? (
            <p className="text-text-muted">{t("noMatches")}</p>
          ) : (
            <div className="cover-grid">
              {discoverPlaylists.map((playlist) => (
                <PlaylistCard key={playlist.id} playlist={playlist} />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}