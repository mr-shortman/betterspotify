/** Makes an own copy of a playlist, which no longer follows the original. */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Playlist } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

const messages = defineMessages({
  en: {
    heading: "Fork playlist",
    hint: "You get your own private copy. Later changes to “{name}” do not reach it.",
    nameLabel: "Name",
    copyName: "{name} (copy)",
    cancel: "Cancel",
    fork: "Fork",
  },
  de: {
    heading: "Playlist forken",
    hint: "Du bekommst eine eigene, private Kopie. Spätere Änderungen an „{name}“ kommen dort nicht an.",
    nameLabel: "Name",
    copyName: "{name} (Kopie)",
    cancel: "Abbrechen",
    fork: "Forken",
  },
});

interface ForkPlaylistDialogProps {
  onClose: () => void;
  playlist: Playlist;
}

/** Mounted only while it is open. */
export function ForkPlaylistDialog({ onClose, playlist }: ForkPlaylistDialogProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState(() =>
    playlist.is_owner ? t("copyName", { name: playlist.name.slice(0, 90) }) : playlist.name,
  );

  const fork = useMutation({
    mutationFn: () => api.post<Playlist>(`/api/playlists/${playlist.id}/fork`, { name: name.trim() }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["playlists"] });
      onClose();
      navigate(`/playlists/${created.id}`);
    },
  });
  const disabled = name.trim() === "" || fork.isPending;

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("heading")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" disabled={disabled} onClick={() => fork.mutate()}>
            {t("fork")}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm wrap-anywhere text-text-muted">{t("hint", { name: playlist.name })}</p>
        <label className="block text-sm text-text-muted" htmlFor="fork-playlist-name">
          {t("nameLabel")}
        </label>
        <input
          id="fork-playlist-name"
          className="field"
          maxLength={100}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (!disabled) fork.mutate();
          }}
        />
        {fork.error && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(fork.error, locale)}
          </p>
        )}
      </div>
    </Dialog>
  );
}
