/** Dialog to edit title, artist, album and year of a track or an uploaded file; reports only changed fields. */
import { useEffect, useState } from "react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { Button } from "../ui/Button";
import { Dialog, DialogFooter } from "../ui/Dialog";
import type { TrackEditChanges } from "./mutations";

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

interface DetailsFormProps {
  onClose: () => void;
  /** Told whether the form holds something that is not saved yet. */
  onDirty?: (dirty: boolean) => void;
  details: { title: string; artist: string; album: string | null; year: number | null };
  edit: { isPending: boolean; error: unknown; reset: () => void };
  onSave: (changes: TrackEditChanges) => void;
}

interface EditDetailsDialogProps extends Omit<DetailsFormProps, "onDirty"> {
  open: boolean;
}

export function EditDetailsDialog({ open, ...props }: EditDetailsDialogProps) {
  const t = useT(messages);
  return (
    <Dialog open={open} onClose={props.onClose} title={t("heading")}>
      <DetailsForm {...props} />
    </Dialog>
  );
}

export function DetailsForm({ onClose, onDirty, details, edit, onSave }: DetailsFormProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [title, setTitle] = useState(details.title);
  const [artist, setArtist] = useState(details.artist);
  const [album, setAlbum] = useState(details.album ?? "");
  const [year, setYear] = useState(details.year === null ? "" : String(details.year));

  useEffect(() => {
    edit.reset();
    setTitle(details.title);
    setArtist(details.artist);
    setAlbum(details.album ?? "");
    setYear(details.year === null ? "" : String(details.year));
  }, [details.title, details.artist, details.album, details.year]);

  const trimmedTitle = title.trim();
  const trimmedArtist = artist.trim();
  const trimmedAlbum = album.trim();
  const trimmedYear = year.trim();
  const parsedYear = trimmedYear === "" ? null : Number(trimmedYear);
  const yearInvalid = trimmedYear !== "" && !Number.isInteger(parsedYear);

  const changes: TrackEditChanges = {};
  if (trimmedTitle !== details.title) changes.title = trimmedTitle;
  if (trimmedArtist !== details.artist) changes.artist = trimmedArtist;
  const nextAlbum = trimmedAlbum === "" ? null : trimmedAlbum;
  if (nextAlbum !== details.album) changes.album = nextAlbum;
  if (parsedYear !== details.year) changes.year = parsedYear;
  const changed = Object.keys(changes).length > 0;
  const canSave = changed && trimmedTitle !== "" && trimmedArtist !== "" && !yearInvalid && !edit.isPending;
  useEffect(() => onDirty?.(changed), [changed]);

  return (
    <>
      <div className="space-y-3">
        <div>
          <label htmlFor="edit-track-title" className="block text-sm font-medium">
            {t("title")}
          </label>
          <input
            id="edit-track-title"
            className="field mt-1.5"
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
            className="field mt-1.5"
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
            className="field mt-1.5"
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
            className="field mt-1.5"
            value={year}
            onChange={(event) => setYear(event.target.value)}
          />
          <p className="mt-1 text-xs text-text-muted">{t("yearHint")}</p>
        </div>
        {edit.error !== null && <p className="text-sm text-danger">{errorMessage(edit.error, locale)}</p>}
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button variant="primary" disabled={!canSave} onClick={() => onSave(changes)}>
          {t("save")}
        </Button>
      </DialogFooter>
    </>
  );
}
