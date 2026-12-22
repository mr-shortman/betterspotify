import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { ListMusic, Trash2 } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import type { SpotifyImport } from "../lib/types";
import { IconButton } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { ProgressBar } from "./ProgressBar";

const messages = defineMessages({
  en: {
    sourceLink: "Spotify link",
    sourceCsv: "CSV file",
    searching: "Searching {searched}/{total}",
    readyForReview: "Ready for review",
    imported: "Imported",
    open: "Open",
    review: "Review",
    delete: "Delete",
    deleteTitle: "Delete this Spotify import?",
    deleteMessage: "Playlists and tracks that were already imported stay.",
  },
  de: {
    sourceLink: "Spotify-Link",
    sourceCsv: "CSV-Datei",
    searching: "Suche {searched}/{total}",
    readyForReview: "Bereit zur Prüfung",
    imported: "Importiert",
    open: "Öffnen",
    review: "Prüfen",
    delete: "Löschen",
    deleteTitle: "Diesen Spotify-Import löschen?",
    deleteMessage: "Bereits importierte Playlists und Titel bleiben erhalten.",
  },
});

/** One Spotify import on the Downloads page: its progress, or the way to the review. */
export function SpotifyImportRow({ item }: { item: SpotifyImport }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.delete<void>(`/api/spotify-imports/${item.id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["spotify-imports"] });
    },
  });

  return (
    <div className="card">
      <div className="flex items-center gap-3">
        <ListMusic size={20} aria-hidden="true" className="shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{item.name}</div>
          <div className="text-sm text-text-muted">
            {item.source === "link" ? t("sourceLink") : t("sourceCsv")} ·{" "}
            {item.status === "searching"
              ? t("searching", { searched: item.searched, total: item.total })
              : item.status === "review"
                ? t("readyForReview")
                : `${t("imported")} · ${formatDateTime(item.created_at, locale)}`}
          </div>
        </div>
        <Link
          to={`/import/spotify/${item.id}`}
          className={
            item.status === "review"
              ? "chip bg-accent! font-semibold text-on-accent!"
              : "chip bg-surface-hover! hover:brightness-110"
          }
        >
          {item.status === "review" ? t("review") : t("open")}
        </Link>
        <IconButton label={t("delete")} size="sm" onClick={() => setDeleteOpen(true)}>
          <Trash2 size={18} aria-hidden="true" />
        </IconButton>
      </div>
      {item.status === "searching" && (
        <div className="mt-3">
          <ProgressBar value={item.total > 0 ? item.searched / item.total : 0} />
        </div>
      )}
      {remove.error !== null && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {errorMessage(remove.error, locale)}
        </p>
      )}
      <ConfirmDialog
        open={deleteOpen}
        title={t("deleteTitle")}
        message={t("deleteMessage")}
        confirmLabel={t("delete")}
        danger
        onConfirm={() => remove.mutate()}
        onClose={() => setDeleteOpen(false)}
      />
    </div>
  );
}
