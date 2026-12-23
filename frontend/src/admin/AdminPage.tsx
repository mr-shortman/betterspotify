/** Admin area: users, invites, storage, yt-dlp, cookies, all jobs, server config. */
import { useQuery } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { JobList } from "../import/JobList";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import type { AdminStats } from "../lib/types";
import { AnalyzersSection } from "./AnalyzersSection";
import { CookiesSection } from "./CookiesSection";
import { InvitesSection } from "./InvitesSection";
import { StorageSection } from "./StorageSection";
import { UsersSection } from "./UsersSection";
import { YtdlpSection } from "./YtdlpSection";
import { SettingsLayout } from "../settings/SettingsLayout";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    jobs: "All imports",
    server: "Server",
    maxParallel: "Max parallel downloads",
    publicUrl: "Public URL",
    lastBackup: "Last backup",
  },
  de: {
    jobs: "Alle Importe",
    server: "Server",
    maxParallel: "Maximale parallele Downloads",
    publicUrl: "Öffentliche URL",
    lastBackup: "Letztes Backup",
  },
});

export function AdminPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const stats = useQuery({
    queryKey: ["admin", "stats"],
    queryFn: () => api.get<AdminStats>("/api/admin/stats"),
  });

  return (
    <SettingsLayout active="admin">
      {stats.isPending && <Spinner />}
      {stats.isError && (
        <p className="text-sm text-danger">{errorMessage(stats.error, locale)}</p>
      )}
      {stats.data && (
        <>
          <UsersSection />
          <InvitesSection />
          <StorageSection storage={stats.data.storage} tracks={stats.data.tracks} />
          <AnalyzersSection />
          <YtdlpSection stats={stats.data} />
          <CookiesSection cookies={stats.data.cookies} />
          <section className="space-y-3">
            <h2>{t("jobs")}</h2>
            <JobList scope="all" />
          </section>
          <section className="space-y-3">
            <h2>{t("server")}</h2>
            <dl className="card grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 text-sm">
              <div className="flex justify-between gap-2">
                <dt className="text-text-muted">{t("maxParallel")}</dt>
                <dd className="font-medium">{stats.data.config.max_parallel_downloads}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-text-muted">{t("publicUrl")}</dt>
                <dd className="truncate font-medium">{stats.data.config.public_url}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-text-muted">{t("lastBackup")}</dt>
                <dd className="font-medium">
                  {stats.data.last_backup_at
                    ? formatDateTime(stats.data.last_backup_at, locale)
                    : "–"}
                </dd>
              </div>
            </dl>
          </section>
        </>
      )}
    </SettingsLayout>
  );
}