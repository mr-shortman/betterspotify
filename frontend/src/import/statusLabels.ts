import type { Locale } from "../i18n";
import { defineMessages, translator } from "../i18n";
import type { Job, JobItem, JobStatus, TrackStatus } from "../lib/types";

export const statusMessages = defineMessages({
  en: {
    track_pending: "Pending",
    track_downloading: "Downloading",
    track_processing: "Processing",
    track_ready: "Ready",
    track_failed: "Failed",
    job_queued: "Queued",
    job_running: "Running",
    job_done: "Done",
    job_failed: "Failed",
    job_incomplete: "Incomplete",
    job_stopped: "Stopped",
    item_queued: "Queued",
    item_downloading: "Downloading",
    item_processing: "Processing",
    item_done: "Done",
    item_reused: "Already in library",
    item_failed: "Failed",
    item_skipped: "Unavailable",
    item_stopped: "Stopped",
  },
  de: {
    track_pending: "Ausstehend",
    track_downloading: "Wird geladen",
    track_processing: "Wird verarbeitet",
    track_ready: "Bereit",
    track_failed: "Fehlgeschlagen",
    job_queued: "In Warteschlange",
    job_running: "Läuft",
    job_done: "Fertig",
    job_failed: "Fehlgeschlagen",
    job_incomplete: "Unvollständig",
    job_stopped: "Gestoppt",
    item_queued: "In Warteschlange",
    item_downloading: "Wird geladen",
    item_processing: "Wird verarbeitet",
    item_done: "Fertig",
    item_reused: "Schon in der Bibliothek",
    item_failed: "Fehlgeschlagen",
    item_skipped: "Nicht verfügbar",
    item_stopped: "Gestoppt",
  },
});

export function trackStatusLabel(status: TrackStatus, locale: Locale): string {
  return translator(statusMessages, locale)(`track_${status}`);
}

/** A finished job whose songs are not all there is not simply "done"; one whose failures are settled is. */
export function shownStatus(job: Job): JobStatus | "incomplete" | "stopped" {
  if (job.status === "queued" || job.status === "running") return job.status;
  if (job.cancelled > 0) return "stopped";
  if (job.unresolved > 0) return job.done > 0 ? "incomplete" : "failed";
  return job.failed > 0 ? "done" : job.status;
}

export function jobStatusLabel(status: ReturnType<typeof shownStatus>, locale: Locale): string {
  return translator(statusMessages, locale)(`job_${status}`);
}

/** `error_code` of items that the user stopped. */
export const CANCELLED = "cancelled";

export function jobItemStatusLabel(item: JobItem, locale: Locale): string {
  const t = translator(statusMessages, locale);
  return t(item.error_code === CANCELLED ? "item_stopped" : `item_${item.status}`);
}
