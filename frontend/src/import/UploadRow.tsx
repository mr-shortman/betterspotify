/** One uploaded file before its import; for a song that the library has already with the question what to do. */
import { useState } from "react";
import { Pencil, X } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { formatDuration } from "../lib/format";
import type { Upload } from "../lib/types";
import { AudioQuality } from "../tracks/AudioQuality";
import { EditDetailsDialog } from "../tracks/EditDetailsDialog";
import { IconButton } from "../ui/Button";
import { Chips } from "../ui/Chips";
import { useDeleteUpload, useEditUpload } from "./useUploads";

export type Decision = "replace" | "keep" | "skip";

const messages = defineMessages({
  en: {
    edit: "Edit details of {title}",
    remove: "Remove {title}",
    inLibrary: "In the library: {song}",
    ownFile: "own file",
    decision: "What to do with {title}",
    replace: "Overwrite",
    keep: "Keep as my private version",
    skip: "Skip",
  },
  de: {
    edit: "Angaben zu {title} bearbeiten",
    remove: "{title} entfernen",
    inLibrary: "In der Bibliothek: {song}",
    ownFile: "eigene Datei",
    decision: "Was soll mit {title} passieren",
    replace: "Überschreiben",
    keep: "Als private Version behalten",
    skip: "Überspringen",
  },
});

function describe(song: { title: string; artist: string; album: string | null; duration_s: number | null }): string {
  return [song.title, song.artist, song.album, formatDuration(song.duration_s)].filter(Boolean).join(" · ");
}

interface UploadRowProps {
  upload: Upload;
  /** What else than skipping is possible with a song that is already there. */
  take?: "replace" | "keep";
  decision: Decision | null;
  onDecide: (decision: Decision) => void;
}

export function UploadRow({ upload, take = "replace", decision, onDecide }: UploadRowProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [editOpen, setEditOpen] = useState(false);
  const edit = useEditUpload();
  const remove = useDeleteUpload();
  const existing = upload.existing_track;
  const { title } = upload;

  return (
    <li className="card py-3!">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{title}</p>
          <p className="truncate text-sm text-text-muted">
            {[upload.artist, upload.album].filter(Boolean).join(" · ")}
          </p>
          {upload.source_audio && <AudioQuality audio={upload} />}
        </div>
        <span className="px-2 text-sm text-text-muted tabular-nums">{formatDuration(upload.duration_s)}</span>
        <IconButton label={t("edit", { title })} size="sm" onClick={() => setEditOpen(true)}>
          <Pencil size={16} aria-hidden="true" />
        </IconButton>
        <IconButton
          label={t("remove", { title })}
          size="sm"
          disabled={remove.isPending}
          onClick={() => remove.mutate(upload.id)}
        >
          <X size={18} aria-hidden="true" />
        </IconButton>
      </div>
      {existing !== null && (
        <div className="mt-2 space-y-2">
          <p className="text-sm text-text-muted wrap-anywhere">
            {t("inLibrary", { song: describe(existing) })}
            {existing.uploaded && ` (${t("ownFile")})`}
          </p>
          <AudioQuality audio={existing} />
          <Chips<Decision | "">
            label={t("decision", { title })}
            value={decision ?? ""}
            onChange={(value) => value !== "" && onDecide(value)}
            options={[
              { value: take, label: t(take) },
              { value: "skip", label: t("skip") },
            ]}
          />
        </div>
      )}
      {remove.isError && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {errorMessage(remove.error, locale)}
        </p>
      )}
      <EditDetailsDialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        details={upload}
        edit={edit}
        onSave={(changes) => edit.mutate({ id: upload.id, changes }, { onSuccess: () => setEditOpen(false) })}
      />
    </li>
  );
}
