/** Dialog to replace a track's YouTube source (POST /api/tracks/{id}/source). */
import { useEffect, useRef, useState } from "react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { youtubeWatchUrl } from "../lib/spotify";
import type { Track } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useToast } from "../ui/Toast";
import { useReplaceSource } from "./mutations";

const messages = defineMessages({
  en: {
    heading: "Replace source",
    hint: "Paste a YouTube link to the right video. The audio is downloaded again; title, likes and playlists stay.",
    currentVideo: "Current video:",
    ownFile: "Currently an uploaded file. It is deleted from the server when you replace it.",
    urlLabel: "YouTube link",
    cancel: "Cancel",
    replace: "Replace",
    started: "Download of the new source started",
  },
  de: {
    heading: "Quelle ersetzen",
    hint: "Füge einen YouTube-Link zum richtigen Video ein. Die Tonspur wird neu geladen; Titel, Likes und Playlists bleiben.",
    currentVideo: "Aktuelles Video:",
    ownFile: "Aktuell eine hochgeladene Datei. Sie wird beim Ersetzen vom Server gelöscht.",
    urlLabel: "YouTube-Link",
    cancel: "Abbrechen",
    replace: "Ersetzen",
    started: "Download der neuen Quelle gestartet",
  },
});

interface ReplaceSourceDialogProps {
  open: boolean;
  onClose: () => void;
  track: Track;
}

export function ReplaceSourceDialog({ open, onClose, track }: ReplaceSourceDialogProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const show = useToast((state) => state.show);
  const replace = useReplaceSource();
  const [url, setUrl] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    replace.reset();
    setUrl("");
    inputRef.current?.focus();
  }, [open, track.id]);

  const currentUrl = youtubeWatchUrl(track.cut?.source_id ?? track.youtube_id);
  const trimmed = url.trim();
  const canSubmit = trimmed !== "" && !replace.isPending;

  function handleSubmit() {
    if (!canSubmit) return;
    replace.mutate(
      { trackId: track.id, url: trimmed },
      {
        onSuccess: () => {
          show(t("started"));
          onClose();
        },
      },
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("heading")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" disabled={!canSubmit} onClick={handleSubmit}>
            {t("replace")}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-text-muted">{t("hint")}</p>
        {track.uploaded ? (
          <p className="text-sm text-text-muted">{t("ownFile")}</p>
        ) : (
          <p className="text-sm text-text-muted">
            {t("currentVideo")}{" "}
            <a
              href={currentUrl}
              target="_blank"
              rel="noreferrer"
              className="text-accent underline"
            >
              {currentUrl}
            </a>
          </p>
        )}
        <div>
          <label htmlFor="replace-source-url" className="block text-sm font-medium">
            {t("urlLabel")}
          </label>
          <input
            ref={inputRef}
            id="replace-source-url"
            autoFocus
            className="field mt-1.5"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                handleSubmit();
              }
            }}
          />
        </div>
        {replace.isError && <p className="text-sm text-danger">{errorMessage(replace.error, locale)}</p>}
      </div>
    </Dialog>
  );
}
