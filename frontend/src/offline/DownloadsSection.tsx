/** Downloads section in the settings. */
import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { useConnection } from "../lib/connection";
import { formatBytes } from "../lib/format";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { DownloadPlace } from "./DownloadPlace";
import { freeSpace, offlineSupported } from "./files";
import { missingTracks, progressOf, useOffline } from "./store";
import { clearOffline, disableSource } from "./sync";

const messages = defineMessages({
  en: {
    title: "Downloads on this device",
    usedFree: "{used} used, {free} free",
    syncing: "Downloading, {missing} tracks left",
    moving: "Moving to the new storage location",
    paused: "Paused, no connection",
    pausedMode: "Paused by the offline mode",
    full: "The device is full. Free some space or remove downloads.",
    liked: "Liked songs",
    playlist: "Playlist",
    album: "Album",
    singles: "Single tracks",
    progress: "{done}/{total}",
    remove: "Remove",
    removeTitle: "Remove download",
    removeMessage: "The tracks are deleted from this device. They stay in the library.",
    removeConfirm: "Remove",
    empty: "Nothing downloaded. Use “Download” on a playlist, an album or your liked songs, or in the menu of a track.",
    hint: "Downloads run only while the app is open.",
    deleteAll: "Delete all downloads",
    deleteAllMessage: "All downloaded tracks are deleted from this device.",
    deleteAllConfirm: "Delete all downloads",
  },
  de: {
    title: "Downloads auf diesem Gerät",
    usedFree: "{used} belegt, {free} frei",
    syncing: "Wird heruntergeladen, noch {missing} Titel",
    moving: "Wird an den neuen Speicherort verschoben",
    paused: "Pausiert, keine Verbindung",
    pausedMode: "Pausiert durch den Offlinemodus",
    full: "Das Gerät ist voll. Schaffe Platz oder entferne Downloads.",
    liked: "Lieblingssongs",
    playlist: "Playlist",
    album: "Album",
    singles: "Einzelne Titel",
    progress: "{done}/{total}",
    remove: "Entfernen",
    removeTitle: "Download entfernen",
    removeMessage: "Die Titel werden von diesem Gerät gelöscht. In der Bibliothek bleiben sie.",
    removeConfirm: "Entfernen",
    empty:
      "Nichts heruntergeladen. Nutze „Herunterladen“ bei einer Playlist, einem Album oder deinen Lieblingssongs oder im Menü eines Titels.",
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
  const [singlesOpen, setSinglesOpen] = useState(false);
  const folder = useOffline((state) => state.folder);
  const access = useOffline((state) => state.access);
  const offlineMode = useConnection((state) => state.offlineMode);
  const lists = sources.filter((source) => source.type !== "track");
  const singles = sources.filter((source) => source.type === "track");

  const used = Object.values(bytes).reduce((sum, size) => sum + size, 0);

  useEffect(() => {
    let cancelled = false;
    void freeSpace().then((value) => {
      if (!cancelled) setFree(value);
    });
    return () => {
      cancelled = true;
    };
  }, [used]);

  const usedLine =
    // Only the browser says how much room it has.
    free === null || folder !== null
      ? formatBytes(used)
      : t("usedFree", { used: formatBytes(used), free: formatBytes(free) });
  const missing = missingTracks(sources, available).length;

  return (
    <section className="space-y-3">
      <h2>{t("title")}</h2>
      <p className="text-sm text-text-muted">{usedLine}</p>
      {status === "syncing" && <p className="text-sm">{t("syncing", { missing })}</p>}
      {status === "moving" && <p className="text-sm">{t("moving")}</p>}
      {status === "paused" && access === "ok" && <p className="text-sm">{t(offlineMode ? "pausedMode" : "paused")}</p>}
      {status === "full" && (
        <p className="text-sm text-danger" role="alert">
          {t("full")}
        </p>
      )}
      <DownloadPlace />

      {sources.length === 0 ? (
        <p className="text-sm text-text-muted">{t("empty")}</p>
      ) : (
        <ul className="space-y-2">
          {lists.map((source) => (
            <li key={source.key} className="flex items-center gap-3 rounded-2xl bg-surface-raised px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {source.type === "liked" ? t("liked") : source.name}
                </span>
                {(source.type === "album" || source.type === "playlist") && (
                  <span className="block truncate text-xs text-text-muted">
                    {t(source.type)}
                    {source.album && ` · ${source.album.artist.name}`}
                  </span>
                )}
              </span>
              <span className="text-sm text-text-muted tabular-nums">{t("progress", progressOf(source, available))}</span>
              <Button size="sm" variant="secondary" onClick={() => setRemoveKey(source.key)}>
                {t("remove")}
              </Button>
            </li>
          ))}
          {singles.length > 0 && (
            <li className="rounded-2xl bg-surface-raised">
              <button
                type="button"
                aria-expanded={singlesOpen}
                className="flex min-h-14 w-full items-center gap-3 rounded-2xl px-4 py-3 text-left"
                onClick={() => setSinglesOpen((open) => !open)}
              >
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{t("singles")}</span>
                <span className="text-sm text-text-muted tabular-nums">
                  {t("progress", progressOf({ tracks: singles.flatMap((source) => source.tracks) }, available))}
                </span>
                <ChevronDown
                  size={18}
                  aria-hidden="true"
                  className={`shrink-0 transition-transform ${singlesOpen ? "rotate-180" : ""}`}
                />
              </button>
              {singlesOpen && (
                <ul className="pb-2">
                  {singles.map((source) => (
                    <li key={source.key} className="flex items-center gap-3 px-4 py-1.5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">{source.name}</span>
                        <span className="block truncate text-xs text-text-muted">{source.tracks[0]?.artist.name}</span>
                      </span>
                      <Button size="sm" variant="secondary" onClick={() => void disableSource(source.key)}>
                        {t("remove")}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )}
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
