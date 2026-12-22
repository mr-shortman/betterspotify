/** What the running upload does, or how the last one ended. */
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RotateCcw, X } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { formatBytes } from "../lib/format";
import { Button, IconButton } from "../ui/Button";
import { ProgressBar } from "./ProgressBar";
import { useUploader } from "./uploader";

/** With a whole folder of unreadable files the list would hide the page. */
const SHOWN_FAILURES = 10;

const messages = defineMessages({
  en: {
    uploading: "Uploading {finished} of {total}",
    bytes: "{sent} of {total}",
    cancel: "Cancel upload",
    known: "Skipped, because the library has the same file: {count}",
    failed: "Not uploaded: {count}",
    more: "and {count} more",
    retry: "Try again",
    dismiss: "Hide",
  },
  de: {
    uploading: "Lädt {finished} von {total} hoch",
    bytes: "{sent} von {total}",
    cancel: "Upload abbrechen",
    known: "Übersprungen, weil die Bibliothek dieselbe Datei schon hat: {count}",
    failed: "Nicht hochgeladen: {count}",
    more: "und {count} weitere",
    retry: "Erneut versuchen",
    dismiss: "Ausblenden",
  },
});

export function UploadProgress() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const upload = useUploader();
  const { active, finished, failed, known } = upload;

  // The server announces every file, but not to a page whose event stream is interrupted.
  useEffect(() => {
    if (!active && finished > 0) void queryClient.invalidateQueries({ queryKey: ["uploads"] });
  }, [active, finished, queryClient]);

  if (!active && failed.length === 0 && known === 0) return null;

  return (
    <section className="card space-y-3">
      {active && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="font-semibold tabular-nums">
                {t("uploading", { finished: upload.finished, total: upload.total })}
              </p>
              <p className="text-sm text-text-muted tabular-nums">
                {t("bytes", { sent: formatBytes(upload.sentBytes), total: formatBytes(upload.totalBytes) })}
              </p>
            </div>
            <IconButton label={t("cancel")} onClick={upload.cancel}>
              <X size={20} aria-hidden="true" />
            </IconButton>
          </div>
          <ProgressBar value={upload.totalBytes > 0 ? upload.sentBytes / upload.totalBytes : 0} />
        </div>
      )}
      {known > 0 && <p className="text-sm text-text-muted">{t("known", { count: known })}</p>}
      {failed.length > 0 && (
        <div role="alert" className="space-y-1 text-sm">
          <p className="font-medium text-danger">{t("failed", { count: failed.length })}</p>
          <ul className="space-y-1 text-text-muted">
            {failed.slice(0, SHOWN_FAILURES).map(({ file, error }, index) => (
              <li key={index} className="wrap-anywhere">
                {file.name}: {errorMessage(error, locale)}
              </li>
            ))}
            {failed.length > SHOWN_FAILURES && <li>{t("more", { count: failed.length - SHOWN_FAILURES })}</li>}
          </ul>
        </div>
      )}
      {!active && (
        <div className="flex flex-wrap gap-2">
          {failed.length > 0 && (
            <Button size="sm" onClick={upload.retry}>
              <RotateCcw size={14} aria-hidden="true" />
              {t("retry")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={upload.dismiss}>
            {t("dismiss")}
          </Button>
        </div>
      )}
    </section>
  );
}
