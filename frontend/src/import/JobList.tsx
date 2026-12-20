import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ListMusic, RotateCcw, Video } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import type { Job, JobDetail } from "../lib/types";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { jobItemStatusLabel, jobStatusLabel } from "./statusLabels";

const messages = defineMessages({
  en: {
    heading: "Imports",
    empty: "No imports yet.",
    report: "{done} of {total} imported, {skipped} unavailable, {failed} failed",
    retry: "Retry failed",
    attempts: "Attempts: {count}",
    expand: "Show details",
    collapse: "Hide details",
  },
  de: {
    heading: "Importe",
    empty: "Noch keine Importe.",
    report: "{done} von {total} importiert, {skipped} nicht verfügbar, {failed} fehlgeschlagen",
    retry: "Fehlgeschlagene wiederholen",
    attempts: "Versuche: {count}",
    expand: "Details zeigen",
    collapse: "Details ausblenden",
  },
});

function ProgressBar({ value }: { value: number }) {
  const percent = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded bg-surface-hover">
      <div className="h-full bg-accent transition-all" style={{ width: `${percent}%` }} />
    </div>
  );
}

function JobRow({ job, scope }: { job: Job; scope: "mine" | "all" }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const detail = useQuery({
    queryKey: ["job", job.id],
    queryFn: () => api.get<JobDetail>(`/api/import/jobs/${job.id}`),
    enabled: expanded,
  });
  const retry = useMutation({
    mutationFn: () => api.post<JobDetail>(`/api/import/jobs/${job.id}/retry`),
    onSuccess: (data) => {
      queryClient.setQueryData(["job", job.id], data);
      void queryClient.invalidateQueries({ queryKey: ["jobs", scope] });
    },
  });

  const finished = job.status === "done" || job.status === "failed";
  const totalProgress = job.total > 0 ? (job.done + job.failed + job.skipped) / job.total : 0;
  const TypeIcon = job.type === "playlist" ? ListMusic : Video;

  return (
    <div className="rounded-lg border border-surface-hover bg-surface-raised p-4">
      <div className="flex items-start gap-3">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-3 text-left"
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
              <span className="font-medium">{job.title}</span>
              <span className="rounded bg-surface-hover px-2 py-0.5 text-xs text-text-muted">
                {jobStatusLabel(job.status, locale)}
              </span>
            </div>
            <div className="mt-0.5 text-xs text-text-muted">
              {formatDateTime(job.created_at, locale)}
              {scope === "all" && <span> · {job.user.username}</span>}
            </div>
          </div>
        </button>
        {job.failed > 0 && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => retry.mutate()}
            disabled={retry.isPending}
          >
            <RotateCcw size={14} aria-hidden="true" />
            {t("retry")}
          </Button>
        )}
      </div>

      <div className="mt-3 space-y-1.5">
        <ProgressBar value={totalProgress} />
        {finished && (
          <div className="text-sm text-text-muted">
            {t("report", {
              done: job.done,
              total: job.total,
              skipped: job.skipped,
              failed: job.failed,
            })}
          </div>
        )}
      </div>

      {expanded && (
        <div className="mt-3 border-t border-surface-hover pt-3">
          {detail.isPending && <Spinner />}
          {detail.isError && (
            <p className="text-sm text-red-400">{errorMessage(detail.error, locale)}</p>
          )}
          {detail.data && (
            <ul className="space-y-2">
              {detail.data.items.map((item) => (
                <li key={item.id} className="text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 truncate">{item.title}</span>
                    <span className="rounded bg-surface-hover px-2 py-0.5 text-xs text-text-muted">
                      {jobItemStatusLabel(item.status, locale)}
                    </span>
                  </div>
                  {item.status === "downloading" && (
                    <div className="mt-1">
                      <ProgressBar value={item.progress} />
                    </div>
                  )}
                  {item.error_code && (
                    <p className="mt-1 text-xs text-red-400">
                      {errorMessage(item.error_code, locale)}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-text-muted">
                    {t("attempts", { count: item.attempts })}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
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

  const sorted = jobs.data
    ? [...jobs.data].sort((a, b) => {
        const time = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        return time !== 0 ? time : b.id - a.id;
      })
    : [];

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{t("heading")}</h2>
      {jobs.isPending && <Spinner />}
      {jobs.isError && <p className="text-sm text-red-400">{errorMessage(jobs.error, locale)}</p>}
      {jobs.data && sorted.length === 0 && <p className="text-sm text-text-muted">{t("empty")}</p>}
      {sorted.map((job) => (
        <JobRow key={job.id} job={job} scope={scope} />
      ))}
    </section>
  );
}
