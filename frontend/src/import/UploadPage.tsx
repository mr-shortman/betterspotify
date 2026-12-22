/** Own music (`/import/files`, SPEC §3.10): choose files, check what was read from them, import. */
import { useRef, useState } from "react";
import { FileMusic, FolderOpen, Trash2 } from "lucide-react";
import { useNavigate } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { isTouchDevice } from "../lib/platform";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { AUDIO_ACCEPT } from "./audioFiles";
import { UploadProgress } from "./UploadProgress";
import { UploadRow, type Decision } from "./UploadRow";
import { useUploader } from "./uploader";
import { useAddFiles } from "./useDropImport";
import { useDeleteUpload, useImportUploads, useUploads } from "./useUploads";

/** More rows only on request: a whole collection can be thousands of files. */
const SHOWN_SONGS = 200;

const messages = defineMessages({
  en: {
    title: "Own music",
    hint: "MP3, FLAC, M4A, OGG, WAV and more, up to 1 GB per file. Everyone on this server can hear imported songs.",
    dropHint: "You can also drop files and folders anywhere in the app.",
    chooseFiles: "Choose files",
    chooseFolder: "Choose folder",
    existing: "Already in the library",
    existingHint:
      "Overwrite puts your file in place of the audio; likes, playlists, details and cover stay. Songs without a decision wait here.",
    replaceAll: "Overwrite all",
    skipAll: "Skip all",
    songs: "New songs",
    showAll: "Show all {count}",
    import: "Import songs ({count})",
    skip: "Skip songs ({count})",
    started: "Import started",
    undecided: "Import started. Songs that wait for your decision: {count}",
    needDecision: "Choose “Overwrite” or “Skip” for these songs first.",
    stillBusy: "Songs that are being loaded right now cannot be overwritten yet. Try again in a moment.",
    discard: "Discard all",
    discardTitle: "Discard all uploaded files?",
    discardMessage: "Files that are not imported yet are deleted from the server. The library stays as it is.",
  },
  de: {
    title: "Eigene Musik",
    hint: "MP3, FLAC, M4A, OGG, WAV und mehr, bis 1 GB pro Datei. Importierte Songs können alle auf diesem Server hören.",
    dropHint: "Du kannst Dateien und Ordner auch irgendwo in der App ablegen.",
    chooseFiles: "Dateien wählen",
    chooseFolder: "Ordner wählen",
    existing: "Schon in der Bibliothek",
    existingHint:
      "Überschreiben setzt deine Datei an die Stelle der Tonspur; Likes, Playlists, Angaben und Cover bleiben. Songs ohne Entscheidung warten hier.",
    replaceAll: "Alle überschreiben",
    skipAll: "Alle überspringen",
    songs: "Neue Songs",
    showAll: "Alle {count} anzeigen",
    import: "Songs importieren ({count})",
    skip: "Songs überspringen ({count})",
    started: "Import gestartet",
    undecided: "Import gestartet. Songs, die auf deine Entscheidung warten: {count}",
    needDecision: "Wähle für diese Songs zuerst „Überschreiben“ oder „Überspringen“.",
    stillBusy: "Songs, die gerade geladen werden, lassen sich noch nicht überschreiben. Versuch es gleich noch einmal.",
    discard: "Alle verwerfen",
    discardTitle: "Alle hochgeladenen Dateien verwerfen?",
    discardMessage: "Noch nicht importierte Dateien werden vom Server gelöscht. Die Bibliothek bleibt, wie sie ist.",
  },
});

export function UploadPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const navigate = useNavigate();
  const show = useToast((state) => state.show);
  const uploading = useUploader((state) => state.active);
  const addFiles = useAddFiles();
  const uploads = useUploads();
  const start = useImportUploads();
  const discard = useDeleteUpload();
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [decisions, setDecisions] = useState<ReadonlyMap<number, Decision>>(new Map());
  const [showAll, setShowAll] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);

  const all = uploads.data ?? [];
  const existing = all.filter((upload) => upload.existing_track !== null);
  const songs = all.filter((upload) => upload.existing_track === null);
  const decided = (decision: Decision) =>
    existing.filter((upload) => decisions.get(upload.id) === decision).map((upload) => upload.id);
  const replace = decided("replace");
  const skip = decided("skip");
  const count = songs.length + replace.length;
  const error = start.error ?? discard.error ?? uploads.error;

  function decideAll(decision: Decision) {
    setDecisions(new Map(existing.map((upload) => [upload.id, decision])));
  }

  function handleImport() {
    start.mutate(
      { replace, skip },
      {
        onSuccess: ({ job, waiting }) => {
          if (job !== null) show(waiting > 0 ? t("undecided", { count: waiting }) : t("started"));
          else if (count > 0) show(t("stillBusy"));
          if (job !== null && waiting === 0 && !useUploader.getState().active) navigate("/import");
        },
      },
    );
  }

  function choose(input: HTMLInputElement) {
    const chosen = [...(input.files ?? [])];
    // The same files can be chosen again.
    input.value = "";
    if (chosen.length > 0) addFiles(chosen);
  }

  return (
    <div className="page max-w-3xl">
      <h1>{t("title")}</h1>

      <section className="space-y-3">
        <p className="text-text-muted">
          {t("hint")} {!isTouchDevice() && t("dropHint")}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant={all.length === 0 ? "primary" : "secondary"} onClick={() => files.current?.click()}>
            <FileMusic size={18} aria-hidden="true" />
            {t("chooseFiles")}
          </Button>
          {!isTouchDevice() && (
            <Button onClick={() => folder.current?.click()}>
              <FolderOpen size={18} aria-hidden="true" />
              {t("chooseFolder")}
            </Button>
          )}
          {all.length > 0 && (
            <Button variant="ghost" disabled={uploading} onClick={() => setDiscardOpen(true)}>
              <Trash2 size={18} aria-hidden="true" />
              {t("discard")}
            </Button>
          )}
        </div>
        <input
          ref={files}
          type="file"
          multiple
          accept={AUDIO_ACCEPT}
          className="hidden"
          aria-label={t("chooseFiles")}
          onChange={(event) => choose(event.target)}
        />
        <input
          ref={folder}
          type="file"
          webkitdirectory=""
          className="hidden"
          aria-label={t("chooseFolder")}
          onChange={(event) => choose(event.target)}
        />
      </section>

      <UploadProgress />
      {uploads.isPending && <Spinner />}

      {existing.length > 0 && (
        <section className="space-y-3">
          <h2>{t("existing")}</h2>
          <p className="text-sm text-text-muted">{t("existingHint")}</p>
          {replace.length + skip.length < existing.length && (
            <p className="text-sm font-medium text-accent">{t("needDecision")}</p>
          )}
          {existing.length > 1 && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => decideAll("replace")}>
                {t("replaceAll")}
              </Button>
              <Button size="sm" onClick={() => decideAll("skip")}>
                {t("skipAll")}
              </Button>
            </div>
          )}
          <ul className="space-y-2">
            {existing.map((upload) => (
              <UploadRow
                key={upload.id}
                upload={upload}
                decision={decisions.get(upload.id) ?? null}
                onDecide={(decision) => setDecisions((current) => new Map(current).set(upload.id, decision))}
              />
            ))}
          </ul>
        </section>
      )}

      {songs.length > 0 && (
        <section className="space-y-3">
          <h2>{t("songs")}</h2>
          <ul className="space-y-2">
            {(showAll ? songs : songs.slice(0, SHOWN_SONGS)).map((upload) => (
              <UploadRow key={upload.id} upload={upload} decision={null} onDecide={() => undefined} />
            ))}
          </ul>
          {!showAll && songs.length > SHOWN_SONGS && (
            <Button onClick={() => setShowAll(true)}>{t("showAll", { count: songs.length })}</Button>
          )}
        </section>
      )}

      {error !== null && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(error, locale)}
        </p>
      )}
      {/* Above the player: sticky elements stop at the padding of the scrolling area. */}
      {all.length > 0 && (
        <div className="sticky bottom-0 z-20 flex justify-end">
          <Button
            variant="primary"
            size="lg"
            className="shadow-float"
            disabled={count + skip.length === 0 || start.isPending}
            onClick={handleImport}
          >
            {count > 0 || skip.length === 0 ? t("import", { count }) : t("skip", { count: skip.length })}
          </Button>
        </div>
      )}

      <ConfirmDialog
        open={discardOpen}
        title={t("discardTitle")}
        message={t("discardMessage")}
        confirmLabel={t("discard")}
        danger
        onConfirm={() => discard.mutate(null)}
        onClose={() => setDiscardOpen(false)}
      />
    </div>
  );
}
