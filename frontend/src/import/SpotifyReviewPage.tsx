import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { Music } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { GOOD_SCORE, scoreLevel } from "../lib/spotify";
import type { JobDetail, SpotifyImportDetail } from "../lib/types";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { SpotifyCandidatePanel } from "./SpotifyCandidatePanel";
import { SpotifyTrackRow, selectedCandidate } from "./SpotifyTrackRow";

const messages = defineMessages({
  en: {
    sourceLink: "Spotify link",
    sourceCsv: "CSV file",
    searching: "Searching on YouTube Music… {searched} of {total}",
    readyForReview: "Ready for review",
    imported: "Imported",
    openPlaylist: "Open playlist",
    truncated: "Only the first 500 tracks are used.",
    delete: "Delete",
    deleteTitle: "Delete this Spotify import?",
    deleteMessage: "Playlists and tracks that were already imported stay.",
    summary: "{good} good · {check} to check · {none} without match",
    filter: "Filter",
    all: "All",
    needsAttention: "Needs attention",
    importTracks: "Import {count} tracks",
  },
  de: {
    sourceLink: "Spotify-Link",
    sourceCsv: "CSV-Datei",
    searching: "Suche auf YouTube Music… {searched} von {total}",
    readyForReview: "Bereit zur Prüfung",
    imported: "Importiert",
    openPlaylist: "Playlist öffnen",
    truncated: "Nur die ersten 500 Titel werden verwendet.",
    delete: "Löschen",
    deleteTitle: "Diesen Spotify-Import löschen?",
    deleteMessage: "Bereits importierte Playlists und Titel bleiben erhalten.",
    summary: "{good} gut · {check} zu prüfen · {none} ohne Treffer",
    filter: "Filter",
    all: "Alle",
    needsAttention: "Braucht Aufmerksamkeit",
    importTracks: "{count} Titel importieren",
  },
});

function ProgressBar({ value }: { value: number }) {
  const percent = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded bg-surface-hover">
      <div className="h-full bg-accent transition-all" style={{ width: `${percent}%` }} />
    </div>
  );
}

export function SpotifyReviewPage() {
  const { id: importId } = useParams<{ id: string }>();
  const id = Number(importId);
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<"all" | "attention">("all");
  const [deleteOpen, setDeleteOpen] = useState(false);

  const detailQuery = useQuery({
    queryKey: ["spotify-import", id],
    queryFn: () => api.get<SpotifyImportDetail>(`/api/spotify-imports/${id}`),
  });

  const confirm = useMutation({
    mutationFn: () => api.post<JobDetail>(`/api/spotify-imports/${id}/confirm`),
    onSuccess: (job) => {
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
      void queryClient.invalidateQueries({ queryKey: ["spotify-imports"] });
      void queryClient.invalidateQueries({ queryKey: ["spotify-import", id] });
      if (job.playlist_id !== null) navigate(`/playlists/${job.playlist_id}`);
    },
  });

  const remove = useMutation({
    mutationFn: () => api.delete<void>(`/api/spotify-imports/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["spotify-imports"] });
      navigate("/import");
    },
  });

  if (detailQuery.isPending) {
    return (
      <div className="p-6">
        <Spinner />
      </div>
    );
  }
  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="p-6">
        <p className="text-sm text-red-400">{errorMessage(detailQuery.error, locale)}</p>
      </div>
    );
  }

  const detail = detailQuery.data;
  const tracks = [...detail.tracks].sort((a, b) => a.position - b.position);
  let good = 0;
  let check = 0;
  let none = 0;
  for (const track of tracks) {
    const candidate = selectedCandidate(track);
    if (!candidate) none += 1;
    else if (scoreLevel(candidate.score) === "good") good += 1;
    else check += 1;
  }
  const selectedCount = tracks.filter((track) => track.selected_youtube_id !== null).length;
  const visibleTracks =
    filter === "all"
      ? tracks
      : tracks.filter((track) => {
          if (track.search_status === "failed") return true;
          const candidate = selectedCandidate(track);
          if (!candidate) return true;
          return candidate.score < GOOD_SCORE;
        });
  const importDisabled =
    detail.status === "searching" ||
    detail.status === "imported" ||
    selectedCount === 0 ||
    confirm.isPending;

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-start">
        {detail.cover_url ? (
          <img
            src={detail.cover_url}
            alt=""
            className="h-40 w-40 shrink-0 rounded object-cover"
          />
        ) : (
          <div
            className="flex h-40 w-40 shrink-0 items-center justify-center rounded bg-surface-hover text-text-muted"
            aria-hidden="true"
          >
            <Music size={48} />
          </div>
        )}
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-xs uppercase tracking-wide text-text-muted">
            {detail.source === "link" ? t("sourceLink") : t("sourceCsv")}
          </p>
          <h1 className="truncate text-3xl font-bold">{detail.name}</h1>
          {detail.status === "searching" && (
            <div className="max-w-md space-y-1.5">
              <p className="text-sm text-text-muted">
                {t("searching", { searched: detail.searched, total: detail.total })}
              </p>
              <ProgressBar
                value={detail.total > 0 ? detail.searched / detail.total : 0}
              />
            </div>
          )}
          {detail.status === "review" && (
            <p className="text-sm text-text-muted">{t("readyForReview")}</p>
          )}
          {detail.status === "imported" && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="text-text-muted">{t("imported")}</span>
              {detail.playlist_id !== null && (
                <Link
                  to={`/playlists/${detail.playlist_id}`}
                  className="font-medium text-accent hover:underline"
                >
                  {t("openPlaylist")}
                </Link>
              )}
            </div>
          )}
          {detail.truncated && (
            <p className="text-xs text-text-muted">{t("truncated")}</p>
          )}
        </div>
        <Button variant="ghost" onClick={() => setDeleteOpen(true)}>
          {t("delete")}
        </Button>
      </header>

      {remove.error && (
        <p role="alert" className="text-sm text-red-400">
          {errorMessage(remove.error, locale)}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-text-muted">
          {t("summary", { good, check, none })}
        </p>
        <div className="flex gap-1" role="group" aria-label={t("filter")}>
          <Button
            size="sm"
            variant={filter === "all" ? "primary" : "secondary"}
            aria-pressed={filter === "all"}
            onClick={() => setFilter("all")}
          >
            {t("all")}
          </Button>
          <Button
            size="sm"
            variant={filter === "attention" ? "primary" : "secondary"}
            aria-pressed={filter === "attention"}
            onClick={() => setFilter("attention")}
          >
            {t("needsAttention")}
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        {visibleTracks.map((track) => (
          <SpotifyTrackRow key={track.id} track={track}>
            <SpotifyCandidatePanel
              importId={detail.id}
              track={track}
              disabled={detail.status === "imported"}
            />
          </SpotifyTrackRow>
        ))}
      </div>

      <div className="sticky bottom-[calc(7rem+env(safe-area-inset-bottom))] z-20 flex flex-wrap items-center justify-end gap-3 border-t border-surface-hover bg-surface py-3 md:bottom-0">
        {confirm.error && (
          <p role="alert" className="mr-auto text-sm text-red-400">
            {errorMessage(confirm.error, locale)}
          </p>
        )}
        <Button
          variant="primary"
          disabled={importDisabled}
          onClick={() => confirm.mutate()}
        >
          {t("importTracks", { count: selectedCount })}
        </Button>
      </div>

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
