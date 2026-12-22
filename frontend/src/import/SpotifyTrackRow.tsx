import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { formatDuration } from "../lib/format";
import { youtubeThumbnail } from "../lib/spotify";
import type { SpotifyCandidate, SpotifyImportTrack } from "../lib/types";
import { Spinner } from "../ui/Spinner";
import { ScoreBadge } from "./ScoreBadge";

const messages = defineMessages({
  en: {
    searching: "Searching…",
    noMatch: "No match selected",
    inLibrary: "In library",
    expand: "Show matches",
    collapse: "Hide matches",
  },
  de: {
    searching: "Wird gesucht…",
    noMatch: "Kein Treffer ausgewählt",
    inLibrary: "In der Bibliothek",
    expand: "Treffer zeigen",
    collapse: "Treffer ausblenden",
  },
});

export function selectedCandidate(track: SpotifyImportTrack): SpotifyCandidate | null {
  if (track.selected_youtube_id === null) return null;
  return track.candidates.find((candidate) => candidate.youtube_id === track.selected_youtube_id) ?? null;
}

interface SpotifyTrackRowProps {
  track: SpotifyImportTrack;
  children?: ReactNode;
}

export function SpotifyTrackRow({ track, children }: SpotifyTrackRowProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [expanded, setExpanded] = useState(false);
  const candidate = selectedCandidate(track);
  const duration =
    track.duration_ms === null ? null : formatDuration(track.duration_ms / 1000);
  const meta = [track.artists.join(", "), track.album, duration].filter(
    (part): part is string => part !== null && part !== "",
  );

  return (
    <div className="rounded-2xl bg-surface-raised">
      <div className="flex flex-wrap items-start gap-3 p-3 md:flex-nowrap">
        <span className="w-6 shrink-0 pt-0.5 text-right text-sm text-text-muted">
          {track.position + 1}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{track.title}</p>
          <p className="truncate text-sm text-text-muted">{meta.join(" · ")}</p>
        </div>
        <div className="flex min-w-0 items-start gap-3 max-md:order-last max-md:w-full max-md:pl-9 md:max-w-md md:flex-1 md:justify-end">
          {track.search_status === "pending" && (
            <span className="flex items-center gap-2 text-sm text-text-muted">
              <Spinner className="h-4 w-4" />
              {t("searching")}
            </span>
          )}
          {track.search_status === "failed" && (
            <span className="text-sm text-danger">{errorMessage(track.error_code, locale)}</span>
          )}
          {track.search_status !== "pending" &&
            track.search_status !== "failed" &&
            (candidate ? (
              <div className="flex min-w-0 items-start gap-3">
                <img
                  src={youtubeThumbnail(candidate)}
                  alt=""
                  loading="lazy"
                  className="h-14 w-24 shrink-0 rounded-xl object-cover"
                />
                <div className="min-w-0 space-y-1">
                  <p className="truncate text-sm font-medium">{candidate.title}</p>
                  <p className="truncate text-xs text-text-muted">
                    {[candidate.channel, formatDuration(candidate.duration_s)]
                      .filter((part) => part !== "")
                      .join(" · ")}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <ScoreBadge score={candidate.score} source={candidate.source} />
                    {candidate.existing_track_id !== null && (
                      <span className="rounded-full bg-surface-hover px-2.5 py-0.5 text-xs text-text-muted">
                        {t("inLibrary")}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <span className="text-sm text-text-muted">{t("noMatch")}</span>
            ))}
        </div>
        <button
          type="button"
          className="flex size-9 shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-surface-hover hover:text-text"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          aria-label={`${expanded ? t("collapse") : t("expand")}: ${track.title}`}
        >
          {expanded ? (
            <ChevronDown size={18} aria-hidden="true" />
          ) : (
            <ChevronRight size={18} aria-hidden="true" />
          )}
        </button>
      </div>
      {expanded && (
        <div className="p-3 pt-1">{children}</div>
      )}
    </div>
  );
}
