/** Merge dialog (SPEC §4): pick another artist, confirm, POST /api/artists/{id}/merge (task 034). */
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { matchesFilter } from "../lib/text";
import type { Artist, ArtistDetail } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    heading: "Merge artist",
    filter: "Filter",
    noOthers: "No other artists to merge into.",
    noMatches: "No matches.",
    mergeConfirm: "All tracks and albums of {source} move to {target}. {source} is removed.",
    merge: "Merge",
    cancel: "Cancel",
  },
  de: {
    heading: "Künstler zusammenführen",
    filter: "Filtern",
    noOthers: "Keine anderen Künstler zum Zusammenführen.",
    noMatches: "Keine Treffer.",
    mergeConfirm: "Alle Titel und Alben von {source} wandern zu {target}. {source} wird entfernt.",
    merge: "Zusammenführen",
    cancel: "Abbrechen",
  },
});

interface MergeArtistDialogProps {
  open: boolean;
  onClose: () => void;
  artist: ArtistDetail;
  /** Invalidates the artist, album, track and search caches (called after the merge). */
  onChanged: () => void;
}

export function MergeArtistDialog({ open, onClose, artist, onChanged }: MergeArtistDialogProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setFilter("");
    setSelectedId(null);
  }, [open]);

  const artistsQuery = useQuery({
    queryKey: ["artists"],
    queryFn: () => api.get<Artist[]>("/api/artists"),
    enabled: open,
  });

  const others = (artistsQuery.data ?? []).filter(
    (candidate) => candidate.id !== artist.id && matchesFilter(filter, candidate.name),
  );
  const selected = others.find((candidate) => candidate.id === selectedId) ?? null;

  const merge = useMutation({
    mutationFn: (intoId: number) => api.post<Artist>(`/api/artists/${artist.id}/merge`, { into_id: intoId }),
    onSuccess: (target) => {
      onChanged();
      onClose();
      navigate(`/artists/${target.id}`, { replace: true });
    },
  });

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
          <Button
            variant="primary"
            disabled={selected === null || merge.isPending}
            onClick={() => merge.mutate(selected!.id)}
          >
            {t("merge")}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <input
          type="search"
          aria-label={t("filter")}
          placeholder={t("filter")}
          className="w-full rounded border border-surface-hover bg-surface px-3 py-2 text-sm"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        {artistsQuery.isPending && <Spinner />}
        {artistsQuery.isError && (
          <p className="text-sm text-red-400">{errorMessage(artistsQuery.error, locale)}</p>
        )}
        {artistsQuery.data && others.length === 0 && (
          <p className="text-sm text-text-muted">{filter === "" ? t("noOthers") : t("noMatches")}</p>
        )}
        {others.length > 0 && (
          <ul className="max-h-56 divide-y divide-surface-hover/60 overflow-y-auto">
            {others.map((candidate) => (
              <li key={candidate.id}>
                <button
                  type="button"
                  aria-pressed={candidate.id === selectedId}
                  className={`flex w-full items-center justify-between gap-3 px-1 py-2 text-left text-sm ${
                    candidate.id === selectedId ? "bg-accent/10" : "hover:bg-surface-hover"
                  }`}
                  onClick={() => setSelectedId(candidate.id)}
                >
                  <span className="min-w-0 truncate font-medium">{candidate.name}</span>
                  <span className="shrink-0 text-text-muted">{candidate.track_count}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {selected && (
          <p className="text-sm text-text-muted">
            {t("mergeConfirm", { source: artist.name, target: selected.name })}
          </p>
        )}
        {merge.error && (
          <p role="alert" className="text-sm text-red-400">{errorMessage(merge.error, locale)}</p>
        )}
      </div>
    </Dialog>
  );
}