/** Songs of the smart shuffle: they play among those of a playlist or the liked songs without belonging to them. */
import { useQuery } from "@tanstack/react-query";
import { Heart, ListPlus, Sparkles } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Playlist, Track } from "../lib/types";
import { useLikeTrack, useSetInPlaylist } from "../tracks/mutations";
import { IconButton } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: {
    suggestion: "Suggestion",
    add: "Add “{title}” to “{name}”",
    like: "Like “{title}”",
    added: "Added “{title}” to “{name}”",
  },
  de: {
    suggestion: "Vorschlag",
    add: "„{title}“ zu „{name}“ hinzufügen",
    like: "„{title}“ zu den Lieblingssongs",
    added: "„{title}“ zu „{name}“ hinzugefügt",
  },
});

/** `compact`: only the symbol, for rows without room. */
export function SuggestionMark({ compact = false }: { compact?: boolean }) {
  const t = useT(messages);
  return (
    <span className="inline-flex items-center gap-1 align-[-0.125em] text-accent" title={compact ? t("suggestion") : undefined}>
      <Sparkles size={14} fill="currentColor" aria-hidden="true" />
      <span className={compact ? "sr-only" : ""}>{t("suggestion")}</span>
    </span>
  );
}

/** Takes a suggestion into the list that plays: one tap. Nothing when the playlist belongs to somebody else. */
export function KeepSuggestionButton({ track, large = false }: { track: Track; large?: boolean }) {
  const type = usePlayer((state) => state.context.type);
  if (type === "liked") return <LikeSuggestion track={track} large={large} />;
  return type === "playlist" ? <AddSuggestion track={track} large={large} /> : null;
}

function LikeSuggestion({ track, large }: { track: Track; large: boolean }) {
  const t = useT(messages);
  const like = useLikeTrack();
  // The full-screen player has a heart of its own.
  if (large) return null;
  return (
    <IconButton label={t("like", { title: track.title })} size="sm" className="text-text-muted" disabled={like.isPending} onClick={() => like.mutate(track)}>
      <Heart size={16} aria-hidden="true" />
    </IconButton>
  );
}

function AddSuggestion({ track, large }: { track: Track; large: boolean }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const toast = useToast((state) => state.show);
  const playlistId = usePlayer((state) => state.context.id);
  const playlist = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
  }).data?.find((item) => item.id === playlistId);
  const add = useSetInPlaylist();
  if (!playlist?.can_add) return null;
  const { id, name } = playlist;

  function handleAdd() {
    // The button is gone with the mark, so only the promise is sure to answer.
    add
      .mutateAsync({ playlistId: id, trackId: track.id, wanted: true })
      .then(() => toast(t("added", { title: track.title, name })))
      .catch((error: unknown) => toast(errorMessage(error, locale)));
  }

  return (
    <IconButton
      label={t("add", { title: track.title, name })}
      size={large ? "md" : "sm"}
      className={large ? "" : "text-text-muted"}
      disabled={add.isPending}
      onClick={handleAdd}
    >
      <ListPlus size={large ? 24 : 16} aria-hidden="true" />
    </IconButton>
  );
}
