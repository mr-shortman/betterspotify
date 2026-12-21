import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { Trash2 } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import type { SpotifyImport } from "../lib/types";
import { IconButton } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";

const messages = defineMessages({
  en: {
    heading: "Spotify imports",
    sourceLink: "Spotify link",
    sourceCsv: "CSV file",
    searching: "Searching {searched}/{total}",
    readyForReview: "Ready for review",
    imported: "Imported",
    open: "Open",
    delete: "Delete",
    deleteTitle: "Delete this Spotify import?",
    deleteMessage: "Playlists and tracks that were already imported stay.",
  },
  de: {
    heading: "Spotify-Importe",
    sourceLink: "Spotify-Link",
    sourceCsv: "CSV-Datei",
    searching: "Suche {searched}/{total}",
    readyForReview: "Bereit zur Prüfung",
    imported: "Importiert",
    open: "Öffnen",
    delete: "Löschen",
    deleteTitle: "Diesen Spotify-Import löschen?",
    deleteMessage: "Bereits importierte Playlists und Titel bleiben erhalten.",
  },
});

export function SpotifyImportList() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const [deleteTarget, setDeleteTarget] = useState<SpotifyImport | null>(null);
  const listQuery = useQuery({
    queryKey: ["spotify-imports"],
    queryFn: () => api.get<SpotifyImport[]>("/api/spotify-imports"),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.delete<void>(`/api/spotify-imports/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["spotify-imports"] });
    },
  });

  const imports = listQuery.data ?? [];
  if (imports.length === 0) return null;

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{t("heading")}</h2>
      {remove.error !== null && (
        <p role="alert" className="text-sm text-red-400">
          {errorMessage(remove.error, locale)}
        </p>
      )}
      <div className="space-y-2">
        {imports.map((imp) => (
          <div
            key={imp.id}
            className="flex items-center gap-3 rounded-lg border border-surface-hover bg-surface-raised p-4"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{imp.name}</span>
                <span className="rounded bg-surface-hover px-2 py-0.5 text-xs text-text-muted">
                  {imp.source === "link" ? t("sourceLink") : t("sourceCsv")}
                </span>
                <span className="text-xs text-text-muted">
                  {imp.status === "searching"
                    ? t("searching", { searched: imp.searched, total: imp.total })
                    : imp.status === "review"
                      ? t("readyForReview")
                      : t("imported")}
                </span>
              </div>
              <div className="mt-0.5 text-xs text-text-muted">
                {formatDateTime(imp.created_at, locale)}
              </div>
            </div>
            <Link
              to={`/import/spotify/${imp.id}`}
              className="text-sm font-medium text-accent hover:underline"
            >
              {t("open")}
            </Link>
            <IconButton label={t("delete")} size="sm" onClick={() => setDeleteTarget(imp)}>
              <Trash2 size={16} aria-hidden="true" />
            </IconButton>
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={deleteTarget !== null}
        title={t("deleteTitle")}
        message={t("deleteMessage")}
        confirmLabel={t("delete")}
        danger
        onConfirm={() => {
          if (deleteTarget !== null) remove.mutate(deleteTarget.id);
        }}
        onClose={() => setDeleteTarget(null)}
      />
    </section>
  );
}
