import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { matchesFilter } from "../lib/text";
import type { Playlist } from "../lib/types";
import { PlaylistCard } from "../playlists/PlaylistCard";
import { NewPlaylistDialog } from "../playlists/NewPlaylistDialog";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    filter: "Filter",
    newPlaylist: "New playlist",
    sharedByOthers: "Shared by others",
    empty: "No playlists yet.",
    noMatches: "No matches.",
  },
  de: {
    filter: "Filtern",
    newPlaylist: "Neue Playlist",
    sharedByOthers: "Von anderen geteilt",
    empty: "Noch keine Playlists.",
    noMatches: "Keine Treffer.",
  },
});

const gridClass = "grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5";

/** Library "Playlists" tab: own and followed playlists, a new-playlist button, and the discover section. */
export function PlaylistsTab() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [filter, setFilter] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);

  const library = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
  });
  const discover = useQuery({
    queryKey: ["playlists", "discover"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=discover"),
  });

  const libraryPlaylists = (library.data ?? []).filter((playlist) => matchesFilter(filter, playlist.name));
  const discoverPlaylists = (discover.data ?? []).filter((playlist) => matchesFilter(filter, playlist.name));
  const hasDiscover = (discover.data?.length ?? 0) > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          aria-label={t("filter")}
          placeholder={t("filter")}
          className="w-64 rounded border border-surface-hover bg-surface px-2 py-1.5 text-sm"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <Button variant="primary" size="sm" onClick={() => setDialogOpen(true)}>
          {t("newPlaylist")}
        </Button>
      </div>

      {library.isPending && <Spinner />}
      {library.isError && <p className="text-sm text-red-400">{errorMessage(library.error, locale)}</p>}
      {library.data && libraryPlaylists.length === 0 && (
        <p className="text-text-muted">{filter === "" ? t("empty") : t("noMatches")}</p>
      )}
      {libraryPlaylists.length > 0 && (
        <div className={gridClass}>
          {libraryPlaylists.map((playlist) => (
            <PlaylistCard key={playlist.id} playlist={playlist} />
          ))}
        </div>
      )}

      {hasDiscover && (
        <section>
          <h2 className="mb-3 text-lg font-semibold">{t("sharedByOthers")}</h2>
          {discoverPlaylists.length === 0 ? (
            <p className="text-text-muted">{t("noMatches")}</p>
          ) : (
            <div className={gridClass}>
              {discoverPlaylists.map((playlist) => (
                <PlaylistCard key={playlist.id} playlist={playlist} />
              ))}
            </div>
          )}
        </section>
      )}

      <NewPlaylistDialog open={dialogOpen} onClose={() => setDialogOpen(false)} />
    </div>
  );
}