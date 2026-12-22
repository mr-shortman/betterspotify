/** Archive of the downloads (`/import/archive`, SPEC §3.11): imports that need nothing any more. */
import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Job } from "../lib/types";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { JobRow, newestFirst } from "./JobList";
import { useClearArchive } from "./useJobActions";

const PAGE_SIZE = 100;

const messages = defineMessages({
  en: {
    title: "Archive",
    hint: "Finished downloads move here after a day.",
    empty: "The archive is empty.",
    clear: "Clear archive",
    clearTitle: "Clear the archive?",
    clearMessage: "All entries are deleted. Loaded songs and their playlists stay, songs that never loaded disappear.",
    more: "Show more",
  },
  de: {
    title: "Archiv",
    hint: "Fertige Downloads kommen nach einem Tag hierher.",
    empty: "Das Archiv ist leer.",
    clear: "Archiv leeren",
    clearTitle: "Archiv leeren?",
    clearMessage: "Alle Einträge werden gelöscht. Geladene Songs und ihre Playlists bleiben, nie geladene Songs verschwinden.",
    more: "Mehr zeigen",
  },
});

export function ArchivePage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [clearOpen, setClearOpen] = useState(false);
  const clear = useClearArchive();
  const archive = useQuery({
    queryKey: ["jobs", "archive", limit],
    queryFn: () => api.get<Job[]>(`/api/import/archive?limit=${limit}`),
    placeholderData: keepPreviousData,
  });
  const jobs = newestFirst(archive.data ?? []);
  const error = archive.error ?? clear.error;

  return (
    <div className="page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>{t("title")}</h1>
        {jobs.length > 0 && (
          <Button disabled={clear.isPending} onClick={() => setClearOpen(true)}>
            <Trash2 size={18} aria-hidden="true" />
            {t("clear")}
          </Button>
        )}
      </div>
      <p className="text-text-muted">{t("hint")}</p>
      {archive.isPending && <Spinner />}
      {error !== null && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(error, locale)}
        </p>
      )}
      {archive.data && jobs.length === 0 && <p className="text-text-muted">{t("empty")}</p>}
      {jobs.length > 0 && (
        <section className="space-y-3">
          {jobs.map((job) => (
            <JobRow key={job.id} job={job} scope="mine" />
          ))}
        </section>
      )}
      {jobs.length >= limit && (
        <Button disabled={archive.isFetching} onClick={() => setLimit(limit + PAGE_SIZE)}>
          {t("more")}
        </Button>
      )}
      <ConfirmDialog
        open={clearOpen}
        title={t("clearTitle")}
        message={t("clearMessage")}
        confirmLabel={t("clear")}
        danger
        onConfirm={() => clear.mutate()}
        onClose={() => setClearOpen(false)}
      />
    </div>
  );
}
