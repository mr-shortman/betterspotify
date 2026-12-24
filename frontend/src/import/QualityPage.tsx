import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, AudioLines, ChevronDown, ChevronUp, Disc3, FileMusic } from "lucide-react";
import { Link } from "react-router";
import { ArtistLink } from "../artists/ArtistLink";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDateTime, formatDuration } from "../lib/format";
import type { QualityPageData, ScanStatus, Track, Upload } from "../lib/types";
import { AudioQuality, RecordingPicker } from "../tracks/AudioQuality";
import { Cover } from "../tracks/Cover";
import { coverId } from "../tracks/coverId";
import { PrivateMark } from "../tracks/PrivateMark";
import { invalidateTrackCaches } from "../tracks/mutations";
import { Button, IconButton } from "../ui/Button";
import { Chips } from "../ui/Chips";
import { ConfirmDialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { PrivateSwitch, usePrivateImport } from "./PrivateSwitch";
import { useUploads } from "./useUploads";

const messages = defineMessages({
  en: {
    title: "Audio quality",
    upload: "Add files",
    intro: "Drop an album here to compare it with your library. Older imports may only have an AAC copy.",
    files: "Compare files",
    more: "Show more files",
    compare: "Check the recording and edition before replacing a song. Likes, playlists and history stay.",
    losslessUpgrade: "Lossless version available",
    match: "Same MusicBrainz recording",
    replace: "Replace audio",
    restore: "Restore original",
    restoreHint: "Add the missing original to this song and keep the existing AAC copy.",
    keep: "Keep private copy",
    add: "Import",
    shared: "This changes the sound for everyone and removes the previous file and any cut.",
    own: "This replaces your previous file and removes any cut.",
    copy: "The shared version stays available. Only you can hear this copy.",
    discard: "Skip",
    discardHint: "Discard this proposed file? The library and the file in the original folder stay untouched.",
    accepted: "Added to downloads",
    songs: "Library",
    order: "Songs you’ve spent the most time listening to appear first.",
    all: "All",
    lossless: "Lossless",
    lossy: "Lossy",
    unknown: "Unknown",
    empty: "No songs in this group.",
    detail: "Audio details for {title}",
    previous: "Previous",
    next: "Next",
    automatic: "Automatic imports",
    private: "Private",
    public: "Shared",
    folder: "Music folder",
    scanning: "Scanning…",
    last: "Last scan {date}",
    skipped: "Could not import {count} files or folders.",
    idle: "Waiting for a CD",
    reading: "Reading CD · {track} of {total}",
    done: "CD read",
    error: "Could not read the CD. Check the drive and cdparanoia.",
  },
  de: {
    title: "Audioqualität",
    upload: "Dateien hinzufügen",
    intro: "Zieh ein Album hierher, um es mit deiner Bibliothek zu vergleichen. Bei älteren Importen ist oft nur die AAC-Kopie vorhanden.",
    files: "Dateien vergleichen",
    more: "Weitere Dateien anzeigen",
    compare: "Prüfe vor dem Ersetzen die Aufnahme und die Ausgabe. Likes, Playlists und Verlauf bleiben erhalten.",
    losslessUpgrade: "Verlustfreie Version verfügbar",
    match: "Gleiche MusicBrainz-Aufnahme",
    replace: "Tonspur ersetzen",
    restore: "Original wiederherstellen",
    restoreHint: "Das fehlende Original wird ergänzt. Die vorhandene AAC-Kopie bleibt erhalten.",
    keep: "Privat behalten",
    add: "Importieren",
    shared: "Das ändert den Klang für alle und entfernt die bisherige Datei und einen möglichen Schnitt.",
    own: "Das ersetzt deine bisherige Datei und entfernt einen möglichen Schnitt.",
    copy: "Die geteilte Version bleibt erhalten. Nur du hörst diese Kopie.",
    discard: "Überspringen",
    discardHint: "Diese vorgeschlagene Datei verwerfen? Bibliothek und Datei im Ursprungsordner bleiben unverändert.",
    accepted: "Zu den Downloads hinzugefügt",
    songs: "Bibliothek",
    order: "Songs mit der längsten Hörzeit stehen oben.",
    all: "Alle",
    lossless: "Verlustfrei",
    lossy: "Verlustbehaftet",
    unknown: "Unbekannt",
    empty: "Keine Songs in dieser Gruppe.",
    detail: "Audiodetails für {title}",
    previous: "Zurück",
    next: "Weiter",
    automatic: "Automatische Importe",
    private: "Privat",
    public: "Geteilt",
    folder: "Musikordner",
    scanning: "Wird durchsucht…",
    last: "Zuletzt geprüft am {date}",
    skipped: "{count} Dateien oder Ordner konnten nicht importiert werden.",
    idle: "Warte auf eine CD",
    reading: "CD wird gelesen · {track} von {total}",
    done: "CD eingelesen",
    error: "CD konnte nicht gelesen werden. Prüfe das Laufwerk und cdparanoia.",
  },
});

function AutomaticImports({ status }: { status: ScanStatus }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  return (
    <section className="card flex items-start gap-3">
      <Disc3 size={22} aria-hidden="true" className="shrink-0 text-accent" />
      <div>
        <p className="font-semibold">{t("automatic")} · {t(status.private ? "private" : "public")}</p>
        <p className="text-sm text-text-muted">
          {[status.folder && t("folder"), status.drive && t(status.disc, { track: status.track, total: status.total }),
            status.scanning ? t("scanning") : status.last_scan && t("last", { date: formatDateTime(status.last_scan, locale) }),
          ].filter(Boolean).join(" · ")}
        </p>
        {status.skipped > 0 && <p className="text-sm text-danger">{t("skipped", { count: status.skipped })}</p>}
      </div>
    </section>
  );
}

function Comparison({ upload }: { upload: Upload }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const show = useToast((state) => state.show);
  const client = useQueryClient();
  const choice = usePrivateImport();
  const privateFile = upload.auto_private ?? choice ?? true;
  const [dialog, setDialog] = useState<"apply" | "discard" | null>(null);
  const existing = upload.existing_track;
  const keep = privateFile && existing && !existing.private;
  const restore = existing && upload.source_id && upload.source_id === existing.youtube_id;
  const action = !existing ? "add" : keep ? "keep" : restore ? "restore" : "replace";
  const decide = useMutation({
    mutationFn: (discard: boolean) => discard
      ? api.delete<void>("/api/uploads/" + upload.id)
      : api.post<void>("/api/quality/uploads/" + upload.id, {
        source_id: upload.source_id, track_id: existing?.id ?? null,
        version: existing?.youtube_id ?? null, private: privateFile,
      }),
    onSuccess: (_, discard) => {
      if (!discard) show(t("accepted"));
    },
    onSettled: async () => {
      invalidateTrackCaches(client);
      void client.invalidateQueries({ queryKey: ["jobs"] });
      await client.invalidateQueries({ queryKey: ["uploads"] });
    },
  });
  const destructive = dialog === "discard" || action === "replace";
  return (
    <li className="card space-y-3">
      {existing && (
        <>
          <div>
            <p className="font-semibold wrap-anywhere">{existing.title} {existing.private && <PrivateMark />}</p>
            <p className="text-sm text-text-muted">{[existing.artist, existing.album, formatDuration(existing.duration_s)].filter(Boolean).join(" · ")}</p>
            <AudioQuality audio={existing} />
          </div>
          <div className="flex items-center gap-2 text-sm text-accent">
            <ArrowDown size={18} aria-hidden="true" />
            {existing.source_audio?.lossless === false && upload.source_audio?.lossless && t("losslessUpgrade")}
            {upload.recording_id && upload.recording_id === existing.recording_id && <span>{t("match")}</span>}
          </div>
        </>
      )}
      <div>
        <p className="font-semibold wrap-anywhere">{upload.title} {privateFile && <PrivateMark />}</p>
        <p className="text-sm text-text-muted wrap-anywhere">
          {[upload.artist, upload.album, formatDuration(upload.duration_s), upload.file_name].filter(Boolean).join(" · ")}
        </p>
        <AudioQuality audio={upload} detail />
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => setDialog("discard")}>{t("discard")}</Button>
        <Button size="sm" variant="primary" disabled={decide.isPending} onClick={() => setDialog("apply")}>{t(action)}</Button>
      </div>
      {decide.error && <p role="alert" className="text-sm text-danger">{errorMessage(decide.error, locale)}</p>}
      <ConfirmDialog
        open={dialog !== null}
        title={upload.title}
        message={dialog === "discard" ? t("discardHint") : !existing ? t(privateFile ? "private" : "public") :
          keep ? t("copy") : restore ? t("restoreHint") : t(existing.private ? "own" : "shared")}
        danger={destructive}
        confirmLabel={dialog === "discard" ? t("discard") : t(action)}
        onConfirm={() => decide.mutate(dialog === "discard")}
        onClose={() => setDialog(null)}
      />
    </li>
  );
}

function QualityRow({ track }: { track: Track }) {
  const t = useT(messages);
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-2xl bg-surface-raised p-3">
      <div className="flex items-center gap-3">
        <Cover size={120} id={coverId(track)} className="size-12 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{track.title} {track.private && <PrivateMark />}</p>
          <p className="truncate text-sm text-text-muted"><ArtistLink artist={track.artist} /> · {formatDuration(track.duration_s)}</p>
          <AudioQuality audio={track} detail={open} />
        </div>
        <IconButton label={t("detail", { title: track.title })} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </IconButton>
      </div>
      {open && <RecordingPicker track={track} />}
    </li>
  );
}

const groups = ["all", "lossless", "lossy", "unknown"] as const;
const pageSize = 50;

export function QualityPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [group, setGroup] = useState<(typeof groups)[number]>("all");
  const [offset, setOffset] = useState(0);
  const [shown, setShown] = useState(12);
  const list = useQuery({
    queryKey: ["tracks", "quality", group, offset],
    queryFn: () => api.get<QualityPageData>("/api/quality?group=" + group + "&offset=" + offset),
    refetchInterval: (query) => query.state.data?.scanner ? 10_000 : false,
  });
  const automatic = useQuery({
    queryKey: ["uploads", "automatic"],
    queryFn: () => api.get<Upload[]>("/api/uploads?automatic=true"),
  });
  const manual = useUploads();
  const files = [...(automatic.data ?? []), ...(manual.data ?? []).filter((item) => item.existing_track)];
  const count = list.data?.counts[group] ?? 0;
  const error = list.error ?? automatic.error ?? manual.error;
  return (
    <div className="page max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>{t("title")}</h1>
        <Link className="chip" to="/import/files"><FileMusic size={18} aria-hidden="true" /> {t("upload")}</Link>
      </div>
      <p className="text-text-muted">{t("intro")}</p>
      {list.data?.scanner && <AutomaticImports status={list.data.scanner} />}
      {error && <p role="alert" className="text-danger">{errorMessage(error, locale)}</p>}
      {files.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2>{t("files")} · {files.length}</h2>
            {files.some((file) => file.auto_private == null) && <PrivateSwitch />}
          </div>
          <p className="text-sm text-text-muted">{t("compare")}</p>
          <ul className="space-y-3">
            {files.slice(0, shown).map((upload) => (
              <Comparison key={[upload.id, upload.source_id, upload.existing_track?.id, upload.existing_track?.youtube_id].join(":")} upload={upload} />
            ))}
          </ul>
          {files.length > shown && <Button onClick={() => setShown(shown + 12)}>{t("more")}</Button>}
        </section>
      )}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2"><AudioLines size={20} aria-hidden="true" /> {t("songs")}</h2>
        <Chips label={t("title")} value={group} onChange={(value) => { setGroup(value); setOffset(0); }}
          options={groups.map((value) => ({ value, label: t(value) + " · " + (list.data?.counts[value] ?? 0) }))} />
        {list.isPending && <Spinner />}
        {list.data && (
          <>
            <p className="text-sm text-text-muted">{t(count ? "order" : "empty")}</p>
            <ul className="space-y-2">{list.data.tracks.map((track) => <QualityRow key={track.youtube_id + ":" + track.id} track={track} />)}</ul>
            {(offset > 0 || count > pageSize) && (
              <div className="flex justify-between">
                <Button disabled={!offset} onClick={() => setOffset(offset - pageSize)}>{t("previous")}</Button>
                <Button disabled={offset + pageSize >= count} onClick={() => setOffset(offset + pageSize)}>{t("next")}</Button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
