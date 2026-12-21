/** Switch for downloading a playlist or the liked songs (SPEC §5.1). */
import { useEffect, useRef, useState } from "react";
import { CircleArrowDown } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { useConnection } from "../lib/connection";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { useToast } from "../ui/Toast";
import { offlineSupported, type OfflineSource } from "./files";
import { useOffline } from "./store";
import { disableSource, enableSource, syncOffline } from "./sync";

const messages = defineMessages({
  en: {
    download: "Download",
    downloading: "Downloading, {done} of {total}",
    downloaded: "Downloaded",
    progress: "{done}/{total}",
    started: "Downloading. Keep the app open until it is done.",
    removeTitle: "Remove download",
    removeMessage: "The tracks are deleted from this device. The playlist stays.",
    removeConfirm: "Remove",
  },
  de: {
    download: "Herunterladen",
    downloading: "Wird heruntergeladen, {done} von {total}",
    downloaded: "Heruntergeladen",
    progress: "{done}/{total}",
    started: "Wird heruntergeladen. Lass die App offen, bis es fertig ist.",
    removeTitle: "Download entfernen",
    removeMessage: "Die Titel werden von diesem Gerät gelöscht. Die Playlist bleibt.",
    removeConfirm: "Entfernen",
  },
});

export function DownloadButton({ source }: { source: OfflineSource }) {
  if (!offlineSupported()) return null;
  return <DownloadControl source={source} />;
}

function DownloadControl({ source }: { source: OfflineSource }) {
  const t = useT(messages);
  const online = useConnection((state) => state.online);
  const sources = useOffline((state) => state.sources);
  const available = useOffline((state) => state.available);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const on = sources.some((candidate) => candidate.key === source.key);
  const ready = source.tracks.filter((track) => track.status === "ready");
  const done = ready.filter((track) => available.has(track.youtube_id)).length;
  const total = ready.length;
  const complete = on && done === total;
  const readyIds = ready.map((track) => track.youtube_id).join("\n");

  const previous = useRef({ key: source.key, readyIds });
  useEffect(() => {
    const before = previous.current;
    previous.current = { key: source.key, readyIds };
    if (!on) return;
    if (before.key === source.key && before.readyIds === readyIds) return;
    void syncOffline();
  }, [on, source.key, readyIds]);

  function handleClick() {
    if (on) {
      setConfirmOpen(true);
      return;
    }
    useToast.getState().show(t("started"));
    void enableSource(source);
  }

  const label = on
    ? complete
      ? t("downloaded")
      : t("progress", { done, total })
    : t("download");

  return (
    <>
      <Button
        variant="secondary"
        aria-pressed={on}
        aria-label={on && !complete ? t("downloading", { done, total }) : undefined}
        disabled={!on && (!online || total === 0)}
        onClick={handleClick}
      >
        <CircleArrowDown size={16} aria-hidden="true" />
        {label}
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        title={t("removeTitle")}
        message={t("removeMessage")}
        confirmLabel={t("removeConfirm")}
        danger
        onConfirm={() => {
          void disableSource(source.key);
        }}
        onClose={() => setConfirmOpen(false)}
      />
    </>
  );
}
