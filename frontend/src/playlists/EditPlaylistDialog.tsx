/** Dialog for playlist owners: name, description, visibility and the custom cover. */
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import type { Playlist, Visibility } from "../lib/types";
import { useSubmitChange } from "../offline/sendChanges";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

const messages = defineMessages({
  en: {
    heading: "Edit playlist",
    nameLabel: "Name",
    descriptionLabel: "Description",
    visibilityLabel: "Visibility",
    private: "Private",
    privateHint: "Only you",
    shared: "Shared",
    sharedHint: "Others can listen and follow",
    collaborative: "Collaborative",
    collaborativeHint: "Others can also add tracks",
    coverLabel: "Cover",
    coverHint: "JPEG, PNG or WebP, up to 5 MB",
    removeCover: "Remove cover",
    save: "Save",
    cancel: "Cancel",
    delete: "Delete",
  },
  de: {
    heading: "Playlist bearbeiten",
    nameLabel: "Name",
    descriptionLabel: "Beschreibung",
    visibilityLabel: "Sichtbarkeit",
    private: "Privat",
    privateHint: "Nur du",
    shared: "Geteilt",
    sharedHint: "Andere können lauschen und folgen",
    collaborative: "Gemeinsam",
    collaborativeHint: "Andere können zusätzlich Titel hinzufügen",
    coverLabel: "Cover",
    coverHint: "JPEG, PNG oder WebP, bis 5 MB",
    removeCover: "Cover entfernen",
    save: "Speichern",
    cancel: "Abbrechen",
    delete: "Löschen",
  },
});

const VISIBILITIES: readonly Visibility[] = ["private", "shared", "collaborative"];

interface EditPlaylistDialogProps {
  open: boolean;
  onClose: () => void;
  playlist: Playlist;
  /** Where the user starts: "Share" goes straight to the visibility. */
  focus?: "name" | "visibility";
  /** Asks before the playlist is deleted. */
  onDelete: () => void;
}

export function EditPlaylistDialog({ open, onClose, playlist, focus = "name", onDelete }: EditPlaylistDialogProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const submit = useSubmitChange();
  const online = useConnection((state) => state.online);
  const [name, setName] = useState(playlist.name);
  const [description, setDescription] = useState(playlist.description);
  const [visibility, setVisibility] = useState<Visibility>(playlist.visibility);
  const seededPlaylistId = useRef<number | null>(null);

  const trimmedName = name.trim();
  const changes: { name?: string; description?: string; visibility?: Visibility } = {};
  if (trimmedName !== "" && trimmedName !== playlist.name) changes.name = trimmedName;
  if (description !== playlist.description) changes.description = description;
  if (visibility !== playlist.visibility) changes.visibility = visibility;
  const hasChanges = Object.keys(changes).length > 0;

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ["playlist", playlist.id] });
    void queryClient.invalidateQueries({ queryKey: ["playlists"] });
  }

  const save = useMutation({
    mutationFn: () => submit({ type: "edit", playlist_id: playlist.id, fields: changes }),
    onSuccess: () => {
      invalidate();
      onClose();
    },
  });

  const updateCover = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return api.put<Playlist>(`/api/playlists/${playlist.id}/cover`, form);
    },
    onSuccess: invalidate,
  });

  const removeCover = useMutation({
    mutationFn: () => api.delete<void>(`/api/playlists/${playlist.id}/cover`),
    onSuccess: invalidate,
  });

  // Seed the fields only when the dialog opens or another playlist is edited; a refetch of the
  // same playlist (e.g. after a cover upload) must not discard unsaved edits.
  useEffect(() => {
    if (!open) {
      seededPlaylistId.current = null;
      return;
    }
    if (seededPlaylistId.current === playlist.id) return;
    seededPlaylistId.current = playlist.id;
    save.reset();
    updateCover.reset();
    removeCover.reset();
    setName(playlist.name);
    setDescription(playlist.description);
    setVisibility(playlist.visibility);
  }, [open, playlist, save, updateCover, removeCover]);

  const visibilityField = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (open && focus === "visibility") {
      visibilityField.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
    }
  }, [open, focus]);

  const error = save.error ?? updateCover.error ?? removeCover.error;

  function handleCoverChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) updateCover.mutate(file);
  }

  function visibilityLabel(value: Visibility): string {
    if (value === "private") return t("private");
    if (value === "shared") return t("shared");
    return t("collaborative");
  }

  function visibilityHint(value: Visibility): string {
    if (value === "private") return t("privateHint");
    if (value === "shared") return t("sharedHint");
    return t("collaborativeHint");
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("heading")}
      footer={
        <>
          <Button variant="ghost" className="mr-auto text-danger" onClick={onDelete}>
            {t("delete")}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" disabled={!hasChanges || save.isPending} onClick={() => save.mutate()}>
            {t("save")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label className="block text-sm text-text-muted" htmlFor="edit-playlist-name">
            {t("nameLabel")}
          </label>
          <input
            id="edit-playlist-name"
            className="field mt-1.5"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div>
          <label className="block text-sm text-text-muted" htmlFor="edit-playlist-description">
            {t("descriptionLabel")}
          </label>
          <textarea
            id="edit-playlist-description"
            rows={3}
            className="field mt-1.5"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        <fieldset ref={visibilityField}>
          <legend className="text-sm text-text-muted">{t("visibilityLabel")}</legend>
          <div className="mt-2 space-y-2">
            {VISIBILITIES.map((value) => (
              <label key={value} className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="edit-playlist-visibility"
                  className="mt-1"
                  checked={visibility === value}
                  onChange={() => setVisibility(value)}
                />
                <span>
                  <span className="font-medium">{visibilityLabel(value)}</span>
                  <span className="block text-xs text-text-muted">{visibilityHint(value)}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div>
          <label className="block text-sm text-text-muted" htmlFor="edit-playlist-cover">
            {t("coverLabel")}
          </label>
          <input
            id="edit-playlist-cover"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="mt-1 block text-sm"
            disabled={!online || updateCover.isPending}
            onChange={handleCoverChange}
          />
          <p className="text-xs text-text-muted">{t("coverHint")}</p>
          {playlist.has_custom_cover && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-2"
              disabled={!online || removeCover.isPending}
              onClick={() => removeCover.mutate()}
            >
              {t("removeCover")}
            </Button>
          )}
        </div>
        {error && <p className="text-sm text-danger">{errorMessage(error, locale)}</p>}
      </div>
    </Dialog>
  );
}