import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDuration } from "../lib/format";
import { youtubeThumbnail, youtubeWatchUrl } from "../lib/spotify";
import type { SpotifyImportDetail, SpotifyImportTrack } from "../lib/types";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { ScoreBadge } from "./ScoreBadge";

const messages = defineMessages({
  en: {
    searching: "Searching…",
    dontImport: "Don't import this track",
    inLibrary: "In library",
    yourLink: "Your link",
    breakdown:
      "Title {title}/45 · Artist {artist}/25 · Duration {duration}/20 · Channel {channel}/10",
    penalty: " · −{penalty} ({words})",
    openOnYoutube: "Open on YouTube",
    queryLabel: "Search query",
    queryPlaceholder: "Artist - Title",
    searchAgain: "Search again",
    linkLabel: "Paste a YouTube link",
    useThisVideo: "Use this video",
  },
  de: {
    searching: "Wird gesucht…",
    dontImport: "Diesen Titel nicht importieren",
    inLibrary: "In der Bibliothek",
    yourLink: "Dein Link",
    breakdown:
      "Titel {title}/45 · Künstler {artist}/25 · Dauer {duration}/20 · Kanal {channel}/10",
    penalty: " · −{penalty} ({words})",
    openOnYoutube: "Auf YouTube öffnen",
    queryLabel: "Suchbegriff",
    queryPlaceholder: "Künstler - Titel",
    searchAgain: "Erneut suchen",
    linkLabel: "YouTube-Link einfügen",
    useThisVideo: "Dieses Video verwenden",
  },
});

interface SpotifyCandidatePanelProps {
  importId: number;
  track: SpotifyImportTrack;
  disabled: boolean;
}

export function SpotifyCandidatePanel({
  importId,
  track,
  disabled,
}: SpotifyCandidatePanelProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const [query, setQuery] = useState(track.query ?? "");
  const [linkUrl, setLinkUrl] = useState("");

  function replaceTrack(updated: SpotifyImportTrack) {
    queryClient.setQueryData<SpotifyImportDetail>(["spotify-import", importId], (current) =>
      current
        ? {
            ...current,
            tracks: current.tracks.map((existing) =>
              existing.id === updated.id ? updated : existing,
            ),
          }
        : current,
    );
  }

  const pick = useMutation({
    mutationFn: (selectedYoutubeId: string | null) =>
      api.patch<SpotifyImportTrack>(
        `/api/spotify-imports/${importId}/tracks/${track.id}`,
        { selected_youtube_id: selectedYoutubeId },
      ),
    onSuccess: replaceTrack,
  });

  const search = useMutation({
    mutationFn: (nextQuery: string) => {
      const trimmed = nextQuery.trim();
      return api.post<SpotifyImportTrack>(
        `/api/spotify-imports/${importId}/tracks/${track.id}/search`,
        trimmed ? { query: trimmed } : {},
      );
    },
    onSuccess: replaceTrack,
  });

  const link = useMutation({
    mutationFn: (url: string) =>
      api.post<SpotifyImportTrack>(
        `/api/spotify-imports/${importId}/tracks/${track.id}/link`,
        { url },
      ),
    onSuccess: (updated) => {
      replaceTrack(updated);
      setLinkUrl("");
    },
  });

  const panelDisabled = disabled || pick.isPending || search.isPending || link.isPending;
  const pendingWithoutCandidates =
    track.search_status === "pending" && track.candidates.length === 0;

  function handleSearch(event: FormEvent) {
    event.preventDefault();
    if (panelDisabled) return;
    search.mutate(query);
  }

  function handleLink(event: FormEvent) {
    event.preventDefault();
    if (panelDisabled) return;
    link.mutate(linkUrl.trim());
  }

  return (
    <div className="space-y-4">
      {pendingWithoutCandidates ? (
        <p className="flex items-center gap-2 text-sm text-text-muted">
          <Spinner className="h-4 w-4" />
          {t("searching")}
        </p>
      ) : (
        <div role="radiogroup" aria-label={track.title} className="space-y-2">
          {track.candidates.map((candidate) => (
            <div
              key={candidate.youtube_id}
              className="flex items-start gap-3 rounded border border-surface-hover p-2"
            >
              <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
                <input
                  type="radio"
                  name={`spotify-candidate-${track.id}`}
                  className="mt-1"
                  checked={track.selected_youtube_id === candidate.youtube_id}
                  onChange={() => pick.mutate(candidate.youtube_id)}
                  disabled={panelDisabled}
                />
                <img
                  src={youtubeThumbnail(candidate)}
                  alt=""
                  loading="lazy"
                  className="h-14 w-24 shrink-0 rounded object-cover"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="truncate text-sm font-medium">{candidate.title}</p>
                  <p className="truncate text-xs text-text-muted">
                    {[candidate.channel, formatDuration(candidate.duration_s)]
                      .filter((part) => part !== "")
                      .join(" · ")}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <ScoreBadge score={candidate.score} source={candidate.source} />
                    {candidate.source === "link" && (
                      <span className="rounded bg-surface-hover px-2 py-0.5 text-xs text-text-muted">
                        {t("yourLink")}
                      </span>
                    )}
                    {candidate.existing_track_id !== null && (
                      <span className="rounded bg-surface-hover px-2 py-0.5 text-xs text-text-muted">
                        {t("inLibrary")}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-text-muted">
                    {t("breakdown", {
                      title: candidate.breakdown.title,
                      artist: candidate.breakdown.artist,
                      duration: candidate.breakdown.duration,
                      channel: candidate.breakdown.channel,
                    })}
                    {candidate.breakdown.penalty > 0 &&
                      t("penalty", {
                        penalty: candidate.breakdown.penalty,
                        words: candidate.penalty_words.join(", "),
                      })}
                  </p>
                  <a
                    href={youtubeWatchUrl(candidate.youtube_id)}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-medium text-accent hover:underline"
                  >
                    {t("openOnYoutube")}
                  </a>
                </div>
              </label>
            </div>
          ))}
          <label className="flex items-center gap-3 rounded border border-surface-hover p-2">
            <input
              type="radio"
              name={`spotify-candidate-${track.id}`}
              checked={track.selected_youtube_id === null}
              onChange={() => pick.mutate(null)}
              disabled={panelDisabled}
            />
            <span className="text-sm">{t("dontImport")}</span>
          </label>
        </div>
      )}
      {pick.error && (
        <p role="alert" className="text-sm text-red-400">
          {errorMessage(pick.error, locale)}
        </p>
      )}

      <form onSubmit={handleSearch} className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 text-sm">
          <span className="block text-text-muted">{t("queryLabel")}</span>
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("queryPlaceholder")}
            disabled={panelDisabled}
            className="mt-1 w-full rounded border border-surface-hover bg-surface px-2 py-1.5 disabled:opacity-50"
          />
        </label>
        <Button type="submit" disabled={panelDisabled}>
          {search.isPending && <Spinner className="h-4 w-4" />}
          {t("searchAgain")}
        </Button>
      </form>
      {search.error && (
        <p role="alert" className="text-sm text-red-400">
          {errorMessage(search.error, locale)}
        </p>
      )}

      <form onSubmit={handleLink} className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 text-sm">
          <span className="block text-text-muted">{t("linkLabel")}</span>
          <input
            type="text"
            value={linkUrl}
            onChange={(event) => setLinkUrl(event.target.value)}
            placeholder="https://www.youtube.com/watch?v=…"
            disabled={panelDisabled}
            className="mt-1 w-full rounded border border-surface-hover bg-surface px-2 py-1.5 disabled:opacity-50"
          />
        </label>
        <Button type="submit" disabled={panelDisabled}>
          {t("useThisVideo")}
        </Button>
      </form>
      {link.error && (
        <p role="alert" className="text-sm text-red-400">
          {errorMessage(link.error, locale)}
        </p>
      )}
    </div>
  );
}
