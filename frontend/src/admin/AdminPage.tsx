/** Admin area (SPEC §6.2 "Admin", appendix B): users, invites, storage, yt-dlp, cookies, all jobs, server config. */
import { useQuery } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { JobList } from "../import/JobList";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import type { AdminStats } from "../lib/types";
import { CookiesSection } from "./CookiesSection";
import { InvitesSection } from "./InvitesSection";
import { StorageSection } from "./StorageSection";
import { UsersSection } from "./UsersSection";
import { YtdlpSection } from "./YtdlpSection";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    title: "Admin",
    jobs: "All imports",
    server: "Server",
    maxParallel: "Max parallel downloads",
    publicUrl: "Public URL",
    lastBackup: "Last backup",
  },
  de: {
    title: "Administration",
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
    <div className="mx-auto max-w-3xl space-y-10 p-8">
      <h1 className="text-2xl font-bold">{t("title")}</h1>
      {stats.isPending && <Spinner />}
      {stats.isError && (
        <p className="text-sm text-red-400">{errorMessage(stats.error, locale)}</p>
      )}
      {stats.data && (
        <>
          <UsersSection />
          <InvitesSection />
          <StorageSection storage={stats.data.storage} tracks={stats.data.tracks} />
          <YtdlpSection stats={stats.data} />
          <CookiesSection cookies={stats.data.cookies} />
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">{t("jobs")}</h2>
            <JobList scope="all" />
          </section>
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">{t("server")}</h2>
            <dl className="grid grid-cols-2 gap-2 rounded-lg border border-surface-hover bg-surface-raised p-4 text-sm">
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
    </div>
  );
}