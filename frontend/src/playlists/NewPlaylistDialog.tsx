import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { useCreatePlaylist } from "../tracks/mutations";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

const messages = defineMessages({
  en: {
    heading: "New playlist",
    nameLabel: "Name",
    create: "Create",
  },
  de: {
    heading: "Neue Playlist",
    nameLabel: "Name",
    create: "Erstellen",
  },
});

interface NewPlaylistDialogProps {
  open: boolean;
  onClose: () => void;
}

/** Dialog that creates a playlist from a name and navigates to the new playlist. */
export function NewPlaylistDialog({ open, onClose }: NewPlaylistDialogProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const create = useCreatePlaylist();
  const [name, setName] = useState("");

  useEffect(() => {
    if (!open) return;
    create.reset();
    setName("");
  }, [open]);

  function submit() {
    const trimmed = name.trim();
    if (trimmed === "" || create.isPending) return;
    create.mutate(trimmed, {
      onSuccess: (playlist) => {
        onClose();
        navigate(`/playlists/${playlist.id}`);
      },
    });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("heading")}
      footer={
        <Button variant="primary" disabled={name.trim() === "" || create.isPending} onClick={submit}>
          {t("create")}
        </Button>
      }
    >
      <div className="space-y-3">
        <label className="block text-sm text-text-muted" htmlFor="new-playlist-name">
          {t("nameLabel")}
        </label>
        <input
          id="new-playlist-name"
          className="w-full rounded border border-surface-hover bg-surface px-2 py-1.5 text-sm"
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            }
          }}
        />
        {create.error && <p className="text-sm text-red-400">{errorMessage(create.error, locale)}</p>}
      </div>
    </Dialog>
  );
}