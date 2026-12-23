import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Archive, ChevronDown, ChevronRight, FileMusic, ListMusic, RotateCcw, Trash2, Video, X } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import type { Job, JobDetail } from "../lib/types";
import { PrivateMark } from "../tracks/PrivateMark";
import { Button, IconButton } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { JobDetails, MissingSongs } from "./JobDetails";
import { ProgressBar } from "./ProgressBar";
import { jobStatusLabel, shownStatus } from "./statusLabels";
import { isActive, needsAttention } from "./useImportActivity";
import { useJobActions } from "./useJobActions";
import { UPLOAD_JOB_URL } from "./useUploads";

const messages = defineMessages({
  en: {
    heading: "Imports",
    empty: "No imports yet.",
    imported: "{done} of {total} imported",
    unavailable: "{count} unavailable",
    stopped: "{count} stopped",
    failed: "{count} failed",
    settled: "{count} settled since",
    retry: "Try again",
    stop: "Stop",
    archive: "Archive",
    delete: "Delete",
    expand: "Show details",
    collapse: "Hide details",
    stopTitle: "Stop this import?",
    stopMessage: "Songs that are already loaded stay. The others disappear from the library again.",
    stopConfirm: "Stop import",
    deleteTitle: "Delete this import?",
    deleteEntry: "Only the entry is deleted. Songs and playlists stay.",
    deleteMissing:
      "Songs that could not be loaded also disappear from the library and from playlists: {count}. Loaded songs stay.",
    deletePlaylist: "The empty playlist is deleted too.",
    uploadAgain: "Their files have to be uploaded again.",
  },
  de: {
    heading: "Importe",
    empty: "Noch keine Importe.",
    imported: "{done} von {total} importiert",
    unavailable: "{count} nicht verfügbar",
    stopped: "{count} gestoppt",
    failed: "{count} fehlgeschlagen",
    settled: "{count} inzwischen erledigt",
    retry: "Erneut versuchen",
    stop: "Stoppen",
    archive: "Archivieren",
    delete: "Löschen",
    expand: "Details zeigen",
    collapse: "Details ausblenden",
    stopTitle: "Diesen Import stoppen?",
    stopMessage: "Schon geladene Songs bleiben. Die anderen verschwinden wieder aus der Bibliothek.",
    stopConfirm: "Import stoppen",
    deleteTitle: "Diesen Import löschen?",
    deleteEntry: "Nur der Eintrag wird gelöscht. Songs und Playlists bleiben.",
    deleteMissing:
      "Songs, die nicht geladen werden konnten, verschwinden auch aus Bibliothek und Playlists: {count}. Geladene Songs bleiben.",
    deletePlaylist: "Die leere Playlist wird auch gelöscht.",
    uploadAgain: "Ihre Dateien müssen neu hochgeladen werden.",
  },
});

export function newestFirst(jobs: Job[]): Job[] {
  return [...jobs].sort((a, b) => {
    const time = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    return time !== 0 ? time : b.id - a.id;
  });
}

/** What became of the songs; nothing for a single song that is there. */
function useReport(job: Job): string {
  const t = useT(messages);
  if (job.total === 1 && job.done === 1) return "";
  const parts = [t("imported", { done: job.done, total: job.total })];
  const unavailable = job.skipped - job.cancelled;
  if (unavailable > 0) parts.push(t("unavailable", { count: unavailable }));
  if (job.cancelled > 0) parts.push(t("stopped", { count: job.cancelled }));
  if (job.unresolved > 0) parts.push(t("failed", { count: job.unresolved }));
  const settled = job.failed - job.unresolved;
  if (settled > 0) parts.push(t("settled", { count: settled }));
  return parts.join(", ");
}

export function JobRow({ job, scope }: { job: Job; scope: "mine" | "all" }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [expanded, setExpanded] = useState(false);
  const [dialog, setDialog] = useState<"stop" | "delete" | null>(null);
  const { retry, cancel, archive, remove } = useJobActions(job);
  const active = isActive(job);
  const missing = needsAttention(job);
  const detail = useQuery({
    queryKey: ["job", job.id],
    queryFn: () => api.get<JobDetail>(`/api/import/jobs/${job.id}`),
    enabled: expanded || missing,
  });

  const report = useReport(job);
  const status = shownStatus(job);
  const progress = job.total > 0 ? (job.done + job.failed + job.skipped) / job.total : 0;
  const isUpload = job.url === UPLOAD_JOB_URL;
  const TypeIcon = isUpload ? FileMusic : job.type === "playlist" ? ListMusic : Video;
  const error = retry.error ?? cancel.error ?? archive.error ?? remove.error;
  const busy = retry.isPending || cancel.isPending || archive.isPending || remove.isPending;

  return (
    <div className="card space-y-3">
      <div className="flex flex-wrap items-start gap-3">
        <button
          type="button"
          className="flex min-w-56 flex-1 items-start gap-3 rounded-xl text-left"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          aria-label={`${expanded ? t("collapse") : t("expand")}: ${job.title}`}
        >
          {expanded ? (
            <ChevronDown size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
          )}
          <TypeIcon size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold wrap-anywhere">{job.title}</span>
              {job.private && <PrivateMark />}
              {!(scope === "mine" && status === "done") && (
                <span className="rounded-full bg-surface-hover px-2.5 py-0.5 text-xs text-text-muted">
                  {jobStatusLabel(status, locale)}
                </span>
              )}
            </div>
            <div className="mt-0.5 text-sm text-text-muted">
              {report !== "" && <span>{report}</span>}
              {report !== "" && " · "}
              {formatDateTime(job.created_at, locale)}
              {scope === "all" && <span> · {job.user.username}</span>}
            </div>
          </div>
        </button>
        <div className="ml-auto flex items-center gap-1">
          {active && (
            <Button size="sm" disabled={busy} onClick={() => setDialog("stop")}>
              <X size={14} aria-hidden="true" />
              {t("stop")}
            </Button>
          )}
          {missing && (
            <Button size="sm" disabled={busy} onClick={() => retry.mutate()}>
              <RotateCcw size={14} aria-hidden="true" />
              {t("retry")}
            </Button>
          )}
          {!active && scope === "mine" && job.archived_at === null && (
            <IconButton label={t("archive")} size="sm" disabled={busy} onClick={() => archive.mutate()}>
              <Archive size={18} aria-hidden="true" />
            </IconButton>
          )}
          {!active && (
            <IconButton label={t("delete")} size="sm" disabled={busy} onClick={() => setDialog("delete")}>
              <Trash2 size={18} aria-hidden="true" />
            </IconButton>
          )}
        </div>
      </div>

      {active && <ProgressBar value={progress} />}
      {error !== null && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(error, locale)}
        </p>
      )}
      {missing && detail.data && <MissingSongs items={detail.data.items} />}
      {expanded && detail.isPending && <Spinner />}
      {expanded && detail.isError && <p className="text-sm text-danger">{errorMessage(detail.error, locale)}</p>}
      {expanded && detail.data && <JobDetails job={detail.data} />}

      <ConfirmDialog
        open={dialog === "stop"}
        title={t("stopTitle")}
        message={isUpload ? `${t("stopMessage")} ${t("uploadAgain")}` : t("stopMessage")}
        confirmLabel={t("stopConfirm")}
        danger
        onConfirm={() => cancel.mutate()}
        onClose={() => setDialog(null)}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        title={t("deleteTitle")}
        message={
          job.unresolved === 0
            ? t("deleteEntry")
            : [
                t("deleteMissing", { count: job.unresolved }),
                ...(job.type === "playlist" && job.playlist_id !== null && job.done === 0 ? [t("deletePlaylist")] : []),
                ...(isUpload ? [t("uploadAgain")] : []),
              ].join(" ")
        }
        confirmLabel={t("delete")}
        danger
        onConfirm={() => remove.mutate()}
        onClose={() => setDialog(null)}
      />
    </div>
  );
}

export function JobList({ scope }: { scope: "mine" | "all" }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const jobs = useQuery({
    queryKey: ["jobs", scope],
    queryFn: () => api.get<Job[]>(`/api/import/jobs?scope=${scope}`),
  });

  const sorted = newestFirst(jobs.data ?? []);

  return (
    <section className="space-y-3">
      <h2>{t("heading")}</h2>
      {jobs.isPending && <Spinner />}
      {jobs.isError && <p className="text-sm text-danger">{errorMessage(jobs.error, locale)}</p>}
      {jobs.data && sorted.length === 0 && <p className="text-sm text-text-muted">{t("empty")}</p>}
      {sorted.map((job) => (
        <JobRow key={job.id} job={job} scope={scope} />
      ))}
    </section>
  );
}
