/** Admin yt-dlp section: version, check/update/download times, update button and restart badge. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import type { AdminStats } from "../lib/types";
import { Button } from "../ui/Button";

const messages = defineMessages({
  en: {
    heading: "yt-dlp",
    version: "Version",
    lastCheck: "Last check",
    lastUpdate: "Last update",
    lastDownload: "Last successful download",
    never: "Never",
    update: "Update yt-dlp",
    managed: "Update yt-dlp when you update the server.",
    updated: "{old} → {new}",
    restartPending: "Restart pending",
    restartNote: "The server restarts when running downloads are finished.",
  },
  de: {
    heading: "yt-dlp",
    version: "Version",
    lastCheck: "Letzte Prüfung",
    lastUpdate: "Letztes Update",
    lastDownload: "Letzter erfolgreicher Download",
    never: "Nie",
    update: "yt-dlp aktualisieren",
    managed: "Aktualisiere yt-dlp zusammen mit dem Server.",
    updated: "{old} → {new}",
    restartPending: "Neustart ausstehend",
    restartNote: "Der Server startet neu, sobald laufende Downloads fertig sind.",
  },
});

interface YtdlpUpdateResult {
  old_version: string;
  new_version: string;
  restart_pending: boolean;
}

interface YtdlpSectionProps {
  stats: AdminStats;
}

export function YtdlpSection({ stats }: YtdlpSectionProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();

  const update = useMutation({
    mutationFn: () => api.post<YtdlpUpdateResult>("/api/admin/ytdlp/update"),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "stats"] });
    },
  });

  const ytdlp = stats.ytdlp;
  const result = update.data;

  const rows: Array<[string, string]> = [
    [t("version"), ytdlp.version],
    [
      t("lastDownload"),
      stats.last_download_success_at
        ? formatDateTime(stats.last_download_success_at, locale)
        : t("never"),
    ],
  ];
  if (ytdlp.updates_enabled) {
    rows.push(
      [t("lastCheck"), ytdlp.last_check_at ? formatDateTime(ytdlp.last_check_at, locale) : t("never")],
      [t("lastUpdate"), ytdlp.last_update_at ? formatDateTime(ytdlp.last_update_at, locale) : t("never")],
    );
  }

  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2">
        <h2>{t("heading")}</h2>
        {ytdlp.restart_pending && (
          <span className="rounded-full bg-warning/20 px-2.5 py-0.5 text-xs text-warning">
            {t("restartPending")}
          </span>
        )}
      </div>
      <dl className="card grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-2">
            <dt className="text-text-muted">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {ytdlp.updates_enabled ? (
        <Button variant="primary" onClick={() => update.mutate()} disabled={update.isPending}>
          {t("update")}
        </Button>
      ) : (
        <p className="text-sm text-text-muted">{t("managed")}</p>
      )}
      {update.isError && (
        <p className="text-sm text-danger" role="alert">
          {errorMessage(update.error, locale)}
        </p>
      )}
      {result !== undefined && (
        <div className="text-sm" role="status">
          <p className="font-medium">
            {t("updated", { old: result.old_version, new: result.new_version })}
          </p>
          {result.restart_pending && <p className="text-text-muted">{t("restartNote")}</p>}
        </div>
      )}
    </section>
  );
}
