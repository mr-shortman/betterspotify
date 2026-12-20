/** Rename dialog (SPEC §4): PATCH /api/artists/{id}; on 409 `artist_exists` it offers the merge (task 034). */
import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { ApiError, api } from "../lib/api";
import type { Artist, ArtistDetail } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

const messages = defineMessages({
  en: {
    heading: "Rename artist",
    name: "Name",
    save: "Save",
    cancel: "Cancel",
    merge: "Merge",
    mergeQuestion: "An artist named {name} already exists. Merge this artist into {name}?",
  },
  de: {
    heading: "Künstler umbenennen",
    name: "Name",
    save: "Speichern",
    cancel: "Abbrechen",
    merge: "Zusammenführen",
    mergeQuestion: "Es gibt schon einen Künstler namens {name}. Diesen Künstler mit {name} zusammenführen?",
  },
});

interface RenameArtistDialogProps {
  open: boolean;
  onClose: () => void;
  artist: ArtistDetail;
  /** Invalidates the artist, album, track and search caches (called after rename and merge). */
  onChanged: () => void;
}

export function RenameArtistDialog({ open, onClose, artist, onChanged }: RenameArtistDialogProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const [name, setName] = useState(artist.name);
  const [conflict, setConflict] = useState<{ otherId: number; otherName: string } | null>(null);

  const rename = useMutation({
    mutationFn: () => api.patch<Artist>(`/api/artists/${artist.id}`, { name: name.trim() }),
    onSuccess: () => {
      onChanged();
      onClose();
    },
    onError: async (error) => {
      if (!(error instanceof ApiError) || error.status !== 409 || error.code !== "artist_exists") return;
      const otherId = Number(error.details.other_id);
      try {
        const other = await api.get<Artist>(`/api/artists/${otherId}`);
        setConflict({ otherId, otherName: other.name });
      } catch {
        setConflict({ otherId, otherName: "" });
      }
    },
  });

  const merge = useMutation({
    mutationFn: (intoId: number) => api.post<Artist>(`/api/artists/${artist.id}/merge`, { into_id: intoId }),
    onSuccess: () => {
      onChanged();
      onClose();
      if (conflict) navigate(`/artists/${conflict.otherId}`, { replace: true });
    },
  });

  useEffect(() => {
    if (!open) return;
    setName(artist.name);
    setConflict(null);
    rename.reset();
    merge.reset();
  }, [open, artist.name]);

  // While the merge question is shown, the rename error is the conflict itself; show the merge error instead.
  const error = conflict === null ? rename.error : merge.error;
  const busy = rename.isPending || merge.isPending;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("heading")}
      footer={
        conflict ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => merge.mutate(conflict.otherId)}>
              {t("merge")}
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button variant="primary" disabled={busy || name.trim() === ""} onClick={() => rename.mutate()}>
              {t("save")}
            </Button>
          </>
        )
      }
    >
      {conflict ? (
        <p className="text-sm">{t("mergeQuestion", { name: conflict.otherName })}</p>
      ) : (
        <div className="space-y-3">
          <label htmlFor="rename-artist-name" className="block text-sm font-medium">
            {t("name")}
          </label>
          <input
            id="rename-artist-name"
            className="w-full rounded border border-surface-hover bg-surface px-3 py-2 text-sm"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-400">{errorMessage(error, locale)}</p>}
    </Dialog>
  );
}