/** What is inside an import: the missing songs with their reason, and all songs on request. */
import { Link } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import type { JobDetail, JobItem } from "../lib/types";
import { ProgressBar } from "./ProgressBar";
import { CANCELLED, jobItemStatusLabel } from "./statusLabels";
import { useSpotifyImports } from "./useImportActivity";

/** More titles per reason only in the details. */
const SHOWN_TITLES = 5;

const messages = defineMessages({
  en: {
    attempts: "Attempts: {count}",
    more: "{titles} and {count} more",
    playlist: "Open playlist",
    matches: "Spotify matches",
  },
  de: {
    attempts: "Versuche: {count}",
    more: "{titles} und {count} weitere",
    playlist: "Playlist öffnen",
    matches: "Spotify-Treffer",
  },
});

/** Songs that are still missing, one paragraph per reason. */
export function MissingSongs({ items }: { items: JobItem[] }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const byReason = new Map<string, string[]>();
  for (const item of items) {
    if (!item.unresolved) continue;
    const reason = errorMessage(item.error_code, locale);
    byReason.set(reason, [...(byReason.get(reason) ?? []), item.title]);
  }
  return (
    <ul className="space-y-2">
      {[...byReason].map(([reason, all]) => {
        const titles = all.slice(0, SHOWN_TITLES).join(", ");
        const count = all.length - SHOWN_TITLES;
        return (
          <li key={reason} className="text-sm">
            <p className="wrap-anywhere">{count > 0 ? t("more", { titles, count }) : titles}</p>
            <p className="text-danger">{reason}</p>
          </li>
        );
      })}
    </ul>
  );
}

export function JobDetails({ job }: { job: JobDetail }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const spotify = useSpotifyImports().data?.find((item) => item.job_id === job.id);
  return (
    <div className="space-y-3">
      {(job.playlist_id !== null || spotify) && (
        <div className="flex flex-wrap gap-2">
          {job.playlist_id !== null && (
            <Link to={`/playlists/${job.playlist_id}`} className="chip">
              {t("playlist")}
            </Link>
          )}
          {spotify && (
            <Link to={`/import/spotify/${spotify.id}`} className="chip">
              {t("matches")}
            </Link>
          )}
        </div>
      )}
      <ul className="space-y-2">
        {job.items.map((item) => (
          <li key={item.id} className="text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate">{item.title}</span>
              <span className="shrink-0 rounded-full bg-surface-hover px-2.5 py-0.5 text-xs text-text-muted">
                {jobItemStatusLabel(item, locale)}
              </span>
            </div>
            {item.status === "downloading" && (
              <div className="mt-1">
                <ProgressBar value={item.progress} />
              </div>
            )}
            {/* The reason of the missing songs stands above the list. */}
            {item.error_code && item.error_code !== CANCELLED && !item.unresolved && (
              <p className="mt-1 text-xs text-danger">{errorMessage(item.error_code, locale)}</p>
            )}
            {item.attempts > 1 && (
              <p className="mt-1 text-xs text-text-muted">{t("attempts", { count: item.attempts })}</p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
