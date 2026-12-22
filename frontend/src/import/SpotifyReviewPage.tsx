import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { Music, Trash2 } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { GOOD_SCORE, scoreLevel } from "../lib/spotify";
import type { JobDetail, SpotifyImportDetail } from "../lib/types";
import { Button } from "../ui/Button";
import { Chips } from "../ui/Chips";
import { DetailHeader } from "../ui/DetailHeader";
import { ConfirmDialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { useGrowingCount } from "../ui/useGrowingCount";
import { PrivateSwitch, usePrivateImport } from "./PrivateSwitch";
import { ProgressBar } from "./ProgressBar";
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
    truncated: "Only the first 500 tracks are used. A CSV file has no limit.",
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
    truncated: "Nur die ersten 500 Titel werden verwendet. Bei einer CSV-Datei gibt es keine Grenze.",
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

  // CSV files can have thousands of tracks.
  const [shown, listEnd] = useGrowingCount(detailQuery.data?.tracks.length ?? 0);
  const isPrivate = usePrivateImport();
  const confirm = useMutation({
    mutationFn: () => api.post<JobDetail>(`/api/spotify-imports/${id}/confirm`, { private: isPrivate }),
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
      <div className="page">
        <Spinner />
      </div>
    );
  }
  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="page">
        <p className="text-sm text-danger">{errorMessage(detailQuery.error, locale)}</p>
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
    // Whether a track has a match is only known after its search.
    if (track.search_status === "pending") check += 1;
    else if (!candidate) none += 1;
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
    <div className="page max-w-5xl">
      <DetailHeader
        cover={
          detail.cover_url ? (
            <img src={detail.cover_url} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-surface-hover" aria-hidden="true">
              <Music size={56} />
            </div>
          )
        }
        kind={detail.source === "link" ? t("sourceLink") : t("sourceCsv")}
        title={detail.name}
      >
        <div className="space-y-2">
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
          <p>{t("summary", { good, check, none })}</p>
        </div>
      </DetailHeader>

      {remove.error && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(remove.error, locale)}
        </p>
      )}

      <div className="flex items-center justify-between gap-2">
        <Chips
          label={t("filter")}
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: t("all") },
            { value: "attention", label: t("needsAttention") },
          ]}
        />
        <Button variant="ghost" onClick={() => setDeleteOpen(true)}>
          <Trash2 size={18} aria-hidden="true" />
          {t("delete")}
        </Button>
      </div>

      <div className="space-y-2">
        {visibleTracks.slice(0, shown).map((track) => (
          <SpotifyTrackRow key={track.id} track={track}>
            <SpotifyCandidatePanel
              importId={detail.id}
              track={track}
              disabled={detail.status === "imported"}
            />
          </SpotifyTrackRow>
        ))}
      </div>

      <div ref={listEnd} />

      {/* Above the player: sticky elements stop at the padding of the scrolling area. */}
      {detail.status !== "imported" && (
        <div className="sticky bottom-0 z-20 flex flex-wrap items-center justify-end gap-3">
          {confirm.error && (
            <p role="alert" className="mr-auto text-sm text-danger">
              {errorMessage(confirm.error, locale)}
            </p>
          )}
          <PrivateSwitch className="shadow-float" />
          <Button
            variant="primary"
            size="lg"
            className="shadow-float"
            disabled={importDisabled}
            onClick={() => confirm.mutate()}
          >
            {t("importTracks", { count: selectedCount })}
          </Button>
        </div>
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
