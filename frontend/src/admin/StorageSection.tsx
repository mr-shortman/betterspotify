/** Admin storage overview: audio, covers, database, backups, disk usage and track counts (SPEC §6.2 "Admin"). */
import { defineMessages, useT } from "../i18n";
import { formatBytes } from "../lib/format";
import type { AdminStats } from "../lib/types";

const messages = defineMessages({
  en: {
    heading: "Storage",
    audio: "Audio",
    covers: "Covers",
    database: "Database",
    backups: "Backups",
    diskFree: "{free} free of {total}",
    tracksHeading: "Tracks",
    total: "Total",
    ready: "Ready",
    failed: "Failed",
    pending: "Pending",
  },
  de: {
    heading: "Speicher",
    audio: "Audio",
    covers: "Cover",
    database: "Datenbank",
    backups: "Backups",
    diskFree: "{free} frei von {total}",
    tracksHeading: "Titel",
    total: "Gesamt",
    ready: "Bereit",
    failed: "Fehlgeschlagen",
    pending: "Ausstehend",
  },
});

interface StorageSectionProps {
  storage: AdminStats["storage"];
  tracks: AdminStats["tracks"];
}

export function StorageSection({ storage, tracks }: StorageSectionProps) {
  const t = useT(messages);
  const usedBytes = Math.max(0, storage.disk_total_bytes - storage.disk_free_bytes);
  const usedPercent =
    storage.disk_total_bytes > 0 ? Math.min(100, (usedBytes / storage.disk_total_bytes) * 100) : 0;

  const rows: Array<[string, string]> = [
    [t("audio"), formatBytes(storage.audio_bytes)],
    [t("covers"), formatBytes(storage.covers_bytes)],
    [t("database"), formatBytes(storage.db_bytes)],
    [t("backups"), formatBytes(storage.backups_bytes)],
  ];

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{t("heading")}</h2>
      <dl className="grid grid-cols-2 gap-2 rounded-lg border border-surface-hover bg-surface-raised p-4 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-2">
            <dt className="text-text-muted">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <div>
        <div
          className="h-2 w-full overflow-hidden rounded bg-surface-hover"
          role="progressbar"
          aria-valuenow={Math.round(usedPercent)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className="h-full bg-accent" style={{ width: `${usedPercent}%` }} />
        </div>
        <p className="mt-1 text-sm text-text-muted">
          {t("diskFree", {
            free: formatBytes(storage.disk_free_bytes),
            total: formatBytes(storage.disk_total_bytes),
          })}
        </p>
      </div>
      <div>
        <h3 className="text-sm font-semibold">{t("tracksHeading")}</h3>
        <dl className="mt-1 flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <div className="flex gap-2">
            <dt className="text-text-muted">{t("total")}</dt>
            <dd className="font-medium">{tracks.total}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-text-muted">{t("ready")}</dt>
            <dd className="font-medium">{tracks.ready}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-text-muted">{t("failed")}</dt>
            <dd className="font-medium">{tracks.failed}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-text-muted">{t("pending")}</dt>
            <dd className="font-medium">{tracks.pending}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}