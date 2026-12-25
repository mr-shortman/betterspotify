/** Own music (`/import/files`): choose files, check what was read from them, import. */
import { useRef, useState } from "react";
import { Disc3, FileMusic, FolderOpen, Trash2 } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { desktopShell } from "../desktop/shell";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { isTouchDevice } from "../lib/platform";
import type { Upload } from "../lib/types";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { AUDIO_ACCEPT } from "./audioFiles";
import { PrivateSwitch, usePrivateImport } from "./PrivateSwitch";
import { UploadProgress } from "./UploadProgress";
import { UploadRow, type Decision } from "./UploadRow";
import { useUploader } from "./uploader";
import { useAddFiles } from "./useDropImport";
import { useDeleteUpload, useImportUploads, useUploads } from "./useUploads";

/** A private import leaves shared songs alone: its file can only become a second, private version. */
function takeOf(upload: Upload, isPrivate: boolean): "replace" | "keep" {
  return isPrivate && upload.existing_track?.private === false ? "keep" : "replace";
}

/** More rows only on request: a whole collection can be thousands of files. */
const SHOWN_SONGS = 200;

const messages = defineMessages({
  en: {
    title: "Own music",
    quality: "Audio quality",
    hint: "MP3, FLAC, M4A, OGG, WAV and more, up to 1 GB per file. Everyone on this server can hear imported songs, except private ones.",
    dropHint: "You can also drop files and folders anywhere in the app.",
    cdHint: "The desktop app for Linux also imports audio CDs.",
    cd: "Import a CD",
    chooseFiles: "Choose files",
    chooseFolder: "Choose folder",
    existing: "Already in the library",
    existingHint:
      "Overwrite puts your file in place of the audio; likes, playlists, details and cover stay. Songs without a decision wait here.",
    existingPrivateHint:
      "A private file never replaces a song that others hear. Keep it as your own private version next to it, or skip it. Songs without a decision wait here.",
    replaceAll: "Overwrite all",
    keepAll: "Keep all",
    skipAll: "Skip all",
    songs: "New songs",
    showAll: "Show all {count}",
    import: "Import songs ({count})",
    skip: "Skip songs ({count})",
    started: "Import started",
    undecided: "Import started. Songs that wait for your decision: {count}",
    needDecision: "Decide first what happens with these songs.",
    stillBusy: "Songs that are being loaded right now cannot be overwritten yet. Try again in a moment.",
    discard: "Discard all",
    discardTitle: "Discard all uploaded files?",
    discardMessage: "Files that are not imported yet are deleted from the server. The library stays as it is.",
  },
  de: {
    title: "Eigene Musik",
    quality: "Audioqualität",
    hint: "MP3, FLAC, M4A, OGG, WAV und mehr, bis 1 GB pro Datei. Importierte Songs können alle auf diesem Server hören, private nur du.",
    dropHint: "Du kannst Dateien und Ordner auch irgendwo in der App ablegen.",
    cdHint: "Audio-CDs liest die Desktop-App für Linux ein.",
    cd: "CD einlesen",
    chooseFiles: "Dateien wählen",
    chooseFolder: "Ordner wählen",
    existing: "Schon in der Bibliothek",
    existingHint:
      "Überschreiben setzt deine Datei an die Stelle der Tonspur; Likes, Playlists, Angaben und Cover bleiben. Songs ohne Entscheidung warten hier.",
    existingPrivateHint:
      "Eine private Datei ersetzt nie einen Song, den andere hören. Behalte sie als eigene private Version daneben oder überspringe sie. Songs ohne Entscheidung warten hier.",
    replaceAll: "Alle überschreiben",
    keepAll: "Alle behalten",
    skipAll: "Alle überspringen",
    songs: "Neue Songs",
    showAll: "Alle {count} anzeigen",
    import: "Songs importieren ({count})",
    skip: "Songs überspringen ({count})",
    started: "Import gestartet",
    undecided: "Import gestartet. Songs, die auf deine Entscheidung warten: {count}",
    needDecision: "Entscheide zuerst, was mit diesen Songs passiert.",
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
  const readsCds = desktopShell()?.cd !== undefined;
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
  const isPrivate = usePrivateImport();
  const takes = existing.map((upload) => takeOf(upload, isPrivate ?? false));
  /** A decision counts only as long as the switch "Private" allows it. */
  const decisionOf = (upload: Upload): Decision | null => {
    const decision = decisions.get(upload.id) ?? null;
    return decision === "skip" || decision === takeOf(upload, isPrivate ?? false) ? decision : null;
  };
  const decided = (decision: Decision) =>
    existing.filter((upload) => decisionOf(upload) === decision).map((upload) => upload.id);
  const replace = decided("replace");
  const keep = decided("keep");
  const skip = decided("skip");
  const count = songs.length + replace.length + keep.length;
  const error = start.error ?? discard.error ?? uploads.error;

  function decideAll(decide: (upload: Upload) => Decision) {
    setDecisions(new Map(existing.map((upload) => [upload.id, decide(upload)])));
  }

  function handleImport() {
    start.mutate(
      { private: isPrivate, replace, keep, skip },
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>{t("title")}</h1>
        <Link className="chip" to="/import/quality">{t("quality")}</Link>
      </div>

      <section className="space-y-3">
        <p className="text-text-muted">
          {t("hint")} {!isTouchDevice() && t("dropHint")} {!isTouchDevice() && !readsCds && t("cdHint")}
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
          {readsCds && (
            <Button onClick={() => navigate("/import/cd")}>
              <Disc3 size={18} aria-hidden="true" />
              {t("cd")}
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
          <p className="text-sm text-text-muted">{t(takes.includes("keep") ? "existingPrivateHint" : "existingHint")}</p>
          {replace.length + keep.length + skip.length < existing.length && (
            <p className="text-sm font-medium text-accent">{t("needDecision")}</p>
          )}
          {existing.length > 1 && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => decideAll((upload) => takeOf(upload, isPrivate ?? false))}>
                {t(takes.includes("keep") ? "keepAll" : "replaceAll")}
              </Button>
              <Button size="sm" onClick={() => decideAll(() => "skip")}>
                {t("skipAll")}
              </Button>
            </div>
          )}
          <ul className="space-y-2">
            {existing.map((upload) => (
              <UploadRow
                key={upload.id}
                upload={upload}
                take={takeOf(upload, isPrivate ?? false)}
                decision={decisionOf(upload)}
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
        <div className="sticky bottom-0 z-20 flex flex-wrap justify-end gap-2">
          <PrivateSwitch className="shadow-float" />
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
