/** Dialog to edit a track's metadata (SPEC appendix B: PATCH /api/tracks/{id}); sends only changed fields. */
import { useEffect, useState } from "react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import type { Track } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useEditTrack, type TrackEditChanges } from "./mutations";

const messages = defineMessages({
  en: {
    heading: "Edit details",
    title: "Title",
    artist: "Artist",
    album: "Album",
    albumHint: "Leave empty for no album",
    year: "Year",
    yearHint: "Leave empty for no year",
    save: "Save",
    cancel: "Cancel",
  },
  de: {
    heading: "Details bearbeiten",
    title: "Titel",
    artist: "Künstler",
    album: "Album",
    albumHint: "Leer lassen für kein Album",
    year: "Jahr",
    yearHint: "Leer lassen für kein Jahr",
    save: "Speichern",
    cancel: "Abbrechen",
  },
});

interface EditTrackDialogProps {
  open: boolean;
  onClose: () => void;
  track: Track;
}

export function EditTrackDialog({ open, onClose, track }: EditTrackDialogProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const edit = useEditTrack();
  const [title, setTitle] = useState(track.title);
  const [artist, setArtist] = useState(track.artist.name);
  const [album, setAlbum] = useState(track.album?.title ?? "");
  const [year, setYear] = useState(track.year === null ? "" : String(track.year));

  useEffect(() => {
    if (!open) return;
    edit.reset();
    setTitle(track.title);
    setArtist(track.artist.name);
    setAlbum(track.album?.title ?? "");
    setYear(track.year === null ? "" : String(track.year));
  }, [open, track]);

  const trimmedTitle = title.trim();
  const trimmedArtist = artist.trim();
  const trimmedAlbum = album.trim();
  const trimmedYear = year.trim();
  const parsedYear = trimmedYear === "" ? null : Number(trimmedYear);
  const yearInvalid = trimmedYear !== "" && !Number.isInteger(parsedYear);
  const canSave = trimmedTitle !== "" && trimmedArtist !== "" && !yearInvalid && !edit.isPending;

  function handleSubmit() {
    const changes: TrackEditChanges = {};
    if (trimmedTitle !== track.title) changes.title = trimmedTitle;
    if (trimmedArtist !== track.artist.name) changes.artist = trimmedArtist;
    const nextAlbum = trimmedAlbum === "" ? null : trimmedAlbum;
    if (nextAlbum !== (track.album?.title ?? null)) changes.album = nextAlbum;
    if (!yearInvalid && parsedYear !== (track.year ?? null)) changes.year = parsedYear;
    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    edit.mutate({ trackId: track.id, changes }, { onSuccess: () => onClose() });
  }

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
          <Button variant="primary" disabled={!canSave} onClick={handleSubmit}>
            {t("save")}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div>
          <label htmlFor="edit-track-title" className="block text-sm font-medium">
            {t("title")}
          </label>
          <input
            id="edit-track-title"
            className="mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2 text-sm"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div>
          <label htmlFor="edit-track-artist" className="block text-sm font-medium">
            {t("artist")}
          </label>
          <input
            id="edit-track-artist"
            className="mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2 text-sm"
            value={artist}
            onChange={(event) => setArtist(event.target.value)}
          />
        </div>
        <div>
          <label htmlFor="edit-track-album" className="block text-sm font-medium">
            {t("album")}
          </label>
          <input
            id="edit-track-album"
            className="mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2 text-sm"
            value={album}
            onChange={(event) => setAlbum(event.target.value)}
          />
          <p className="mt-1 text-xs text-text-muted">{t("albumHint")}</p>
        </div>
        <div>
          <label htmlFor="edit-track-year" className="block text-sm font-medium">
            {t("year")}
          </label>
          <input
            id="edit-track-year"
            type="number"
            className="mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2 text-sm"
            value={year}
            onChange={(event) => setYear(event.target.value)}
          />
          <p className="mt-1 text-xs text-text-muted">{t("yearHint")}</p>
        </div>
        {edit.isError && <p className="text-sm text-red-400">{errorMessage(edit.error, locale)}</p>}
      </div>
    </Dialog>
  );
}
