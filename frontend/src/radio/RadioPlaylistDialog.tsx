/** Makes a playlist of a radio, with all of its songs. */
import { useState } from "react";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import type { Radio } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useRadioPlaylist } from "./actions";

const messages = defineMessages({
  en: {
    heading: "Make a playlist",
    hint: "All songs of the radio stay in your library, also the skipped ones. What is still missing is downloaded. The radio itself stays as it is.",
    nameLabel: "Name",
    cancel: "Cancel",
    create: "Create",
  },
  de: {
    heading: "Zur Playlist machen",
    hint: "Alle Songs des Radios bleiben in deiner Bibliothek, auch die übersprungenen. Was noch fehlt, wird heruntergeladen. Das Radio selbst bleibt, wie es ist.",
    nameLabel: "Name",
    cancel: "Abbrechen",
    create: "Erstellen",
  },
});

interface RadioPlaylistDialogProps {
  radio: Radio;
  onClose: () => void;
}

/** Mounted only while it is open. */
export function RadioPlaylistDialog({ radio, onClose }: RadioPlaylistDialogProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const [name, setName] = useState(() => `Radio: ${radio.title}`.slice(0, 100));
  const create = useRadioPlaylist();
  const disabled = name.trim() === "" || create.isPending;

  function submit() {
    create.mutate(
      { radio, name: name.trim() },
      {
        onSuccess: (playlist) => {
          onClose();
          void navigate(`/playlists/${playlist.id}`);
        },
      },
    );
  }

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
          <Button variant="primary" disabled={disabled} onClick={submit}>
            {t("create")}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm wrap-anywhere text-text-muted">{t("hint")}</p>
        <label className="block text-sm text-text-muted" htmlFor="radio-playlist-name">
          {t("nameLabel")}
        </label>
        <input
          id="radio-playlist-name"
          className="field"
          maxLength={100}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (!disabled) submit();
          }}
        />
        {create.error && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(create.error, locale)}
          </p>
        )}
      </div>
    </Dialog>
  );
}
