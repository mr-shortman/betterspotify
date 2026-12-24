/** Form to replace a track's YouTube source (POST /api/tracks/{id}/source). */
import { useEffect, useState } from "react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { youtubeWatchUrl } from "../lib/spotify";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/Dialog";
import { useToast } from "../ui/Toast";
import { AudioQuality, RecordingPicker } from "./AudioQuality";
import type { EditFormProps } from "./editForm";
import { useReplaceSource } from "./mutations";

const messages = defineMessages({
  en: {
    hint: "Paste a YouTube link to the right video. The audio is downloaded again; title, likes and playlists stay.",
    currentVideo: "Current video:",
    currentAudio: "SoundCloud",
    ownFile: "Currently an uploaded file. It is deleted from the server when you replace it.",
    urlLabel: "YouTube link",
    cancel: "Cancel",
    replace: "Replace",
    started: "Download of the new source started",
  },
  de: {
    hint: "Füge einen YouTube-Link zum richtigen Video ein. Die Tonspur wird neu geladen; Titel, Likes und Playlists bleiben.",
    currentVideo: "Aktuelles Video:",
    currentAudio: "SoundCloud",
    ownFile: "Aktuell eine hochgeladene Datei. Sie wird beim Ersetzen vom Server gelöscht.",
    urlLabel: "YouTube-Link",
    cancel: "Abbrechen",
    replace: "Ersetzen",
    started: "Download der neuen Quelle gestartet",
  },
});

export function SourceForm({ onClose, onSaved, onDirty, track }: EditFormProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const show = useToast((state) => state.show);
  const replace = useReplaceSource();
  const [url, setUrl] = useState("");

  const currentUrl = track.soundcloud_url ?? youtubeWatchUrl(track.cut?.source_id ?? track.youtube_id);
  const trimmed = url.trim();
  const canSubmit = trimmed !== "" && !replace.isPending;
  useEffect(() => onDirty?.(trimmed !== ""), [trimmed]);

  function handleSubmit() {
    if (!canSubmit) return;
    replace.mutate(
      { trackId: track.id, url: trimmed },
      {
        onSuccess: () => {
          show(t("started"));
          onSaved();
        },
      },
    );
  }

  return (
    <>
      <div className="space-y-3">
        <AudioQuality audio={track} detail />
        {track.status === "ready" && <RecordingPicker track={track} />}
        <p className="text-sm text-text-muted">{t("hint")}</p>
        {track.uploaded ? (
          <p className="text-sm text-text-muted">{t("ownFile")}</p>
        ) : (
          <p className="text-sm text-text-muted">
            {t(track.soundcloud_url ? "currentAudio" : "currentVideo")}{" "}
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
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button variant="primary" disabled={!canSubmit} onClick={handleSubmit}>
          {t("replace")}
        </Button>
      </DialogFooter>
    </>
  );
}
