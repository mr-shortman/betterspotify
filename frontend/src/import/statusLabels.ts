import type { Locale } from "../i18n";
import { defineMessages, translator } from "../i18n";
import type { JobItemStatus, JobStatus, TrackStatus } from "../lib/types";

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
    item_queued: "Queued",
    item_downloading: "Downloading",
    item_processing: "Processing",
    item_done: "Done",
    item_reused: "Already in library",
    item_failed: "Failed",
    item_skipped: "Unavailable",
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
    item_queued: "In Warteschlange",
    item_downloading: "Wird geladen",
    item_processing: "Wird verarbeitet",
    item_done: "Fertig",
    item_reused: "Schon in der Bibliothek",
    item_failed: "Fehlgeschlagen",
    item_skipped: "Nicht verfügbar",
  },
});

export function trackStatusLabel(status: TrackStatus, locale: Locale): string {
  return translator(statusMessages, locale)(`track_${status}`);
}

export function jobStatusLabel(status: JobStatus, locale: Locale): string {
  return translator(statusMessages, locale)(`job_${status}`);
}

export function jobItemStatusLabel(status: JobItemStatus, locale: Locale): string {
  return translator(statusMessages, locale)(`item_${status}`);
}
