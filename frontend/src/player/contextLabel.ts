/** Name of what is playing: the playlist, album or artist the queue came from. */
import { useQuery } from "@tanstack/react-query";
import { defineMessages, useT } from "../i18n";
import { api } from "../lib/api";
import type { Playlist } from "../lib/types";
import { useRadio } from "../radio/actions";
import { contextOnly } from "./queue";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: { liked: "Liked songs", library: "Library", search: "Search", radio: "Radio: {title}" },
  de: { liked: "Lieblingssongs", library: "Bibliothek", search: "Suche", radio: "Radio: {title}" },
});

export function useContextLabel(): string | null {
  const t = useT(messages);
  const context = usePlayer((state) => state.context);
  // Not a track the user queued: that may be of another album or artist.
  const track = usePlayer(
    (state) =>
      contextOnly(state.queue.slice(0, state.index + 1)).at(-1) ?? contextOnly(state.queue)[0] ?? null,
  );
  const playlists = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
    enabled: context.type === "playlist",
  });
  const radio = useRadio(context.type === "radio");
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
    case "radio":
      return radio.data?.seed_track_id === context.id ? t("radio", { title: radio.data?.title ?? "" }) : "Radio";
    case "tracks":
      return t("library");
    default:
      return null;
  }
}
