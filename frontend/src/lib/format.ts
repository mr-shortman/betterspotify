import type { Locale } from "../i18n";

export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "–";
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

/** Times that people type: `83`, `1:23`, `1:02:03`, each also with a fraction (`1:23.5`); null when it is none. */
export function parseTime(text: string): number | null {
  const match = /^(?:(?:(\d+):)?(\d{1,3}):)?(\d+(?:[.,]\d+)?)$/.exec(text.trim());
  if (!match) return null;
  const seconds = Number(match[3]!.replace(",", "."));
  if (match[2] !== undefined && seconds >= 60) return null;
  return Math.round((Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + seconds) * 1000);
}

/** The way back for a text field: `1:23`, or `1:23.5` when the time is not a full second. */
export function formatTime(ms: number): string {
  const fraction = Math.round((ms % 1000) / 10) / 100;
  if (fraction >= 1) return formatDuration(ms / 1000 + 1);
  return formatDuration(ms / 1000) + (fraction > 0 ? String(fraction).slice(1) : "");
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** Human-readable size, base 1024, one decimal above bytes (`0 B`, `1.5 KB`, `5.0 GB`). */
export function formatBytes(bytes: number): string {
  const value = Math.max(0, bytes);
  if (value < 1024) return `${value} B`;
  let scaled = value;
  let unit = 0;
  while (scaled >= 1024 && unit < BYTE_UNITS.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  return `${scaled.toFixed(1)} ${BYTE_UNITS[unit]}`;
}

function intlLocale(locale: Locale): string {
  return locale === "de" ? "de-DE" : "en-US";
}

export function formatDateTime(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));
}

export function formatRelative(iso: string, locale: Locale, now: Date = new Date()): string {
  const formatter = new Intl.RelativeTimeFormat(intlLocale(locale), { numeric: "auto" });
  const diffMs = new Date(iso).getTime() - now.getTime();
  const absSeconds = Math.abs(diffMs) / 1000;
  if (absSeconds < 60) return formatter.format(Math.round(diffMs / 1000), "second");
  if (absSeconds < 3600) return formatter.format(Math.round(diffMs / 60_000), "minute");
  if (absSeconds < 86_400) return formatter.format(Math.round(diffMs / 3_600_000), "hour");
  return formatter.format(Math.round(diffMs / 86_400_000), "day");
}
