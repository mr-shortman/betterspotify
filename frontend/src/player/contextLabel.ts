/** Name of what is playing: the playlist, album or artist the queue came from (SPEC §6.1). */
import { useQuery } from "@tanstack/react-query";
import { defineMessages, useT } from "../i18n";
import { api } from "../lib/api";
import type { Playlist } from "../lib/types";
import { currentTrack, usePlayer } from "./store";

const messages = defineMessages({
  en: { liked: "Liked songs", library: "Library", search: "Search" },
  de: { liked: "Lieblingssongs", library: "Bibliothek", search: "Suche" },
});

export function useContextLabel(): string | null {
  const t = useT(messages);
  const context = usePlayer((state) => state.context);
  const track = usePlayer(currentTrack);
  const playlists = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
    enabled: context.type === "playlist",
  });
  if (track === null) return null;
  switch (context.type) {
    case "playlist":
      return playlists.data?.find((playlist) => playlist.id === context.id)?.name ?? null;
    case "album":
      return track.album?.title ?? null;
    case "artist":
      return track.artist.name;
    case "liked":
      return t("liked");
    case "search":
      return t("search");
    case "tracks":
      return t("library");
    default:
      return null;
  }
}
