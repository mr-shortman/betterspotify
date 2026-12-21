/** Downloads section in the settings (SPEC §5.1, §6.2). */
import { useEffect, useState } from "react";
import { defineMessages, useT } from "../i18n";
import { formatBytes } from "../lib/format";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { offlineSupported } from "./files";
import { missingTracks, useOffline } from "./store";
import { clearOffline, disableSource } from "./sync";

const messages = defineMessages({
  en: {
    title: "Downloads on this device",
    usedFree: "{used} used, {free} free",
    syncing: "Downloading, {missing} tracks left",
    paused: "Paused, no connection",
    full: "The device is full. Free some space or remove downloads.",
    liked: "Liked songs",
    progress: "{done}/{total}",
    remove: "Remove",
    removeTitle: "Remove download",
    removeMessage: "The tracks are deleted from this device. The playlist stays.",
    removeConfirm: "Remove",
    empty: "Nothing downloaded. Use “Download” on a playlist or your liked songs.",
    hint: "Downloads run only while the app is open.",
    deleteAll: "Delete all downloads",
    deleteAllMessage: "All downloaded tracks are deleted from this device.",
    deleteAllConfirm: "Delete all downloads",
  },
  de: {
    title: "Downloads auf diesem Gerät",
    usedFree: "{used} belegt, {free} frei",
    syncing: "Wird heruntergeladen, noch {missing} Titel",
    paused: "Pausiert, keine Verbindung",
    full: "Das Gerät ist voll. Schaffe Platz oder entferne Downloads.",
    liked: "Favoriten",
    progress: "{done}/{total}",
    remove: "Entfernen",
    removeTitle: "Download entfernen",
    removeMessage: "Die Titel werden von diesem Gerät gelöscht. Die Playlist bleibt.",
    removeConfirm: "Entfernen",
    empty: "Nichts heruntergeladen. Nutze „Herunterladen“ bei einer Playlist oder deinen Favoriten.",
    hint: "Downloads laufen nur, solange die App offen ist.",
    deleteAll: "Alle Downloads löschen",
    deleteAllMessage: "Alle heruntergeladenen Titel werden von diesem Gerät gelöscht.",
    deleteAllConfirm: "Alle Downloads löschen",
  },
});

export function DownloadsSection() {
  if (!offlineSupported()) return null;
  return <DownloadsContent />;
}

function DownloadsContent() {
  const t = useT(messages);
  const sources = useOffline((state) => state.sources);
  const available = useOffline((state) => state.available);
  const bytes = useOffline((state) => state.bytes);
  const status = useOffline((state) => state.status);
  const [free, setFree] = useState<number | null>(null);
  const [removeKey, setRemoveKey] = useState<string | null>(null);
  const [deleteAllOpen, setDeleteAllOpen] = useState(false);

  const used = Object.values(bytes).reduce((sum, size) => sum + size, 0);

  useEffect(() => {
    const estimate = navigator.storage?.estimate;
    if (typeof estimate !== "function") {
      setFree(null);
      return;
    }
    let cancelled = false;
    void Promise.resolve(navigator.storage.estimate())
      .then((value) => {
        if (cancelled) return;
        const quota = value?.quota;
        const usage = value?.usage;
        setFree(
          typeof quota === "number" && typeof usage === "number"
            ? Math.max(0, quota - usage)
            : null,
        );
      })
      .catch(() => {
        if (!cancelled) setFree(null);
      });
    return () => {
      cancelled = true;
    };
  }, [used]);

  const usedLine =
    free === null
      ? formatBytes(used)
      : t("usedFree", { used: formatBytes(used), free: formatBytes(free) });
  const missing = missingTracks(sources, available).length;

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{t("title")}</h2>
      <p className="text-sm text-text-muted">{usedLine}</p>
      {status === "syncing" && <p className="text-sm">{t("syncing", { missing })}</p>}
      {status === "paused" && <p className="text-sm">{t("paused")}</p>}
      {status === "full" && (
        <p className="text-sm text-red-400" role="alert">
          {t("full")}
        </p>
      )}

      {sources.length === 0 ? (
        <p className="text-sm text-text-muted">{t("empty")}</p>
      ) : (
        <ul className="space-y-2">
          {sources.map((source) => {
            const ready = source.tracks.filter((track) => track.status === "ready");
            const done = ready.filter((track) => available.has(track.youtube_id)).length;
            const name = source.type === "liked" ? t("liked") : source.name;
            return (
              <li
                key={source.key}
                className="flex items-center justify-between gap-3 rounded-lg bg-surface-raised px-4 py-3"
              >
                <span className="text-sm font-medium">{name}</span>
                <span className="text-sm text-text-muted">
                  {t("progress", { done, total: ready.length })}
                </span>
                <Button size="sm" variant="secondary" onClick={() => setRemoveKey(source.key)}>
                  {t("remove")}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <p className="text-sm text-text-muted">{t("hint")}</p>
      <Button variant="danger" onClick={() => setDeleteAllOpen(true)}>
        {t("deleteAll")}
      </Button>

      <ConfirmDialog
        open={removeKey !== null}
        title={t("removeTitle")}
        message={t("removeMessage")}
        confirmLabel={t("removeConfirm")}
        danger
        onConfirm={() => {
          if (removeKey !== null) void disableSource(removeKey);
        }}
        onClose={() => setRemoveKey(null)}
      />
      <ConfirmDialog
        open={deleteAllOpen}
        title={t("deleteAll")}
        message={t("deleteAllMessage")}
        confirmLabel={t("deleteAllConfirm")}
        danger
        onConfirm={() => {
          void clearOffline();
        }}
        onClose={() => setDeleteAllOpen(false)}
      />
    </section>
  );
}
