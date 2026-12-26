/** Downloads (`/import`): add links, then what needs the user, what is loading and what is done. */
import { useEffect, useRef, useState } from "react";
import { AudioLines, Archive, Disc3, FileMusic, Plus } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { unfinished, useRipper } from "../cd/ripper";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { AddDialog } from "./AddDialog";
import { JobRow, newestFirst } from "./JobList";
import { LinkCards } from "./LinkCards";
import { SpotifyImportRow } from "./SpotifyImportRow";
import { isActive, needsAttention, useMyJobs, useSpotifyImports } from "./useImportActivity";
import { useArchiveDone } from "./useJobActions";
import { useLinkImport } from "./useLinkImport";
import { usePendingUpgrades, useUploads } from "./useUploads";

const messages = defineMessages({
  en: {
    quality: "Audio quality",
    compare: "Automatic imports to review · {count}",
    title: "Downloads",
    add: "Add",
    linksLabel: "Links",
    linksPlaceholder: "One YouTube, SoundCloud or Spotify playlist link per line",
    preview: "Preview",
    attention: "Needs you",
    active: "Loading",
    done: "Done",
    archive: "Archive",
    archiveAll: "Archive all",
    empty: "Nothing going on right now. Search for music or add a link.",
    started: "Added to the downloads",
    ownMusic: "Own music",
    uploaded: "Songs uploaded, not imported yet: {count}",
    review: "Review",
    cd: "Import a CD",
    cdActive: "{album}: {done} of {total}",
    cdStopped: "{album}: stopped at {done} of {total}",
    show: "Show",
  },
  de: {
    quality: "Audioqualität",
    compare: "Automatische Importe zum Prüfen · {count}",
    title: "Downloads",
    add: "Hinzufügen",
    linksLabel: "Links",
    linksPlaceholder: "Ein YouTube-, SoundCloud- oder Spotify-Playlist-Link pro Zeile",
    preview: "Vorschau",
    attention: "Braucht dich",
    active: "Lädt gerade",
    done: "Fertig",
    archive: "Archiv",
    archiveAll: "Alle archivieren",
    empty: "Gerade ist nichts los. Such nach Musik oder füge einen Link hinzu.",
    started: "Zu den Downloads hinzugefügt",
    ownMusic: "Eigene Musik",
    uploaded: "Songs hochgeladen, noch nicht importiert: {count}",
    review: "Prüfen",
    cd: "CD einlesen",
    cdActive: "{album}: {done} von {total}",
    cdStopped: "{album}: angehalten bei {done} von {total}",
    show: "Anzeigen",
  },
});

function LinkForm({ initial, onDone }: { initial: string; onDone: () => void }) {
  const t = useT(messages);
  const show = useToast((state) => state.show);
  const [input, setInput] = useState(initial);
  const links = useLinkImport(() => {
    show(t("started"));
    setInput("");
    onDone();
  });
  const autoStarted = useRef(false);

  useEffect(() => {
    if (initial === "" || autoStarted.current) return;
    autoStarted.current = true;
    void links.previewText(initial);
    // Only the link the page was opened with is read without a click.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="max-w-3xl space-y-3">
      <label className="block text-sm font-medium">
        <span>{t("linksLabel")}</span>
        <textarea
          className="field mt-1.5 min-h-24"
          placeholder={t("linksPlaceholder")}
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
      </label>
      <Button disabled={links.previewing} onClick={() => void links.previewText(input)}>
        {t("preview")}
      </Button>
      <LinkCards links={links} />
    </section>
  );
}

/** Uploaded files that wait on their own page. */
function UploadsRow({ count }: { count: number }) {
  const t = useT(messages);
  return (
    <div className="card flex items-center gap-3">
      <FileMusic size={20} aria-hidden="true" className="shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold">{t("ownMusic")}</div>
        <div className="text-sm text-text-muted">{t("uploaded", { count })}</div>
      </div>
      <Link to="/import/files" className="chip bg-accent! font-semibold text-on-accent!">
        {t("review")}
      </Link>
    </div>
  );
}

/** The CD that is being read, as long as something of it is missing. */
function CdRow() {
  const t = useT(messages);
  const { rip, active, states } = useRipper();
  if (rip === null) return null;
  const left = unfinished(rip, states).length;
  if (left === 0) return null;
  const total = rip.songs.length;
  return (
    <div className="card flex items-center gap-3">
      <Disc3 size={20} aria-hidden="true" className="shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{t("cd")}</p>
        <p className="truncate text-sm text-text-muted">
          {t(active ? "cdActive" : "cdStopped", { album: rip.album || "CD", done: total - left, total })}
        </p>
      </div>
      <Link to="/import/cd" className="chip">
        {t("show")}
      </Link>
    </div>
  );
}

export function ImportPage() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [searchParams, setSearchParams] = useSearchParams();
  const url = searchParams.get("url") ?? "";
  const formOpen = url !== "" || searchParams.has("add");
  const [addOpen, setAddOpen] = useState(false);
  const jobsQuery = useMyJobs();
  const spotifyQuery = useSpotifyImports();
  const uploads = useUploads().data?.length ?? 0;
  const archiveDone = useArchiveDone();
  const proposals = usePendingUpgrades().data ?? 0;

  const jobs = newestFirst(jobsQuery.data ?? []);
  // Once imported, the download job stands for it.
  const spotify = (spotifyQuery.data ?? []).filter((item) => item.status !== "imported");
  const review = spotify.filter((item) => item.status === "review");
  const searching = spotify.filter((item) => item.status === "searching");
  const failed = jobs.filter(needsAttention);
  const active = jobs.filter(isActive);
  const done = jobs.filter((job) => !isActive(job) && !needsAttention(job));
  const groups = [
    { key: "attention", uploads, proposals, spotify: review, jobs: failed },
    { key: "active", uploads: 0, proposals: 0, spotify: searching, jobs: active },
    { key: "done", uploads: 0, proposals: 0, spotify: [], jobs: done },
  ] as const;
  const pending = jobsQuery.isPending || spotifyQuery.isPending;

  return (
    <div className="page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>{t("title")}</h1>
        <div className="flex gap-2">
          <Link to="/import/quality" className="chip">
            <AudioLines size={18} aria-hidden="true" />
            <span className="max-sm:sr-only">{t("quality")}</span>
          </Link>
          <Link to="/import/archive" className="chip">
            <Archive size={18} aria-hidden="true" />
            <span className="max-sm:sr-only">{t("archive")}</span>
          </Link>
          <Button onClick={() => setAddOpen(true)}>
            <Plus size={18} aria-hidden="true" />
            {t("add")}
          </Button>
        </div>
      </div>

      {formOpen && <LinkForm key={url} initial={url} onDone={() => setSearchParams({}, { replace: true })} />}

      <CdRow />
      {pending && <Spinner />}
      {[jobsQuery, spotifyQuery].map(
        (query, index) =>
          query.isError && (
            <p key={index} className="text-sm text-danger">
              {errorMessage(query.error, locale)}
            </p>
          ),
      )}
      {!pending && !formOpen && jobs.length + spotify.length + uploads + proposals === 0 && (
        <p className="text-text-muted">{t("empty")}</p>
      )}
      {groups.map(
        (group) =>
          group.proposals + group.uploads + group.spotify.length + group.jobs.length > 0 && (
            <section key={group.key} className="space-y-3">
              <div className="flex min-h-9 items-center justify-between gap-3">
                <h2>{t(group.key)}</h2>
                {group.key === "done" && (
                  <Button size="sm" variant="ghost" disabled={archiveDone.isPending} onClick={() => archiveDone.mutate()}>
                    <Archive size={14} aria-hidden="true" />
                    {t("archiveAll")}
                  </Button>
                )}
              </div>
              {group.key === "done" && archiveDone.isError && (
                <p role="alert" className="text-sm text-danger">
                  {errorMessage(archiveDone.error, locale)}
                </p>
              )}
              {group.proposals > 0 && (
                <div className="card flex items-center gap-3">
                  <AudioLines size={20} aria-hidden="true" className="shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{t("quality")}</p>
                    <p className="text-sm text-text-muted">{t("compare", { count: group.proposals })}</p>
                  </div>
                  <Link to="/import/quality" className="chip bg-accent! font-semibold text-on-accent!">{t("review")}</Link>
                </div>
              )}
              {group.uploads > 0 && <UploadsRow count={group.uploads} />}
              {group.spotify.map((item) => (
                <SpotifyImportRow key={item.id} item={item} />
              ))}
              {group.jobs.map((job) => (
                <JobRow key={job.id} job={job} scope="mine" />
              ))}
            </section>
          ),
      )}
      <AddDialog open={addOpen} onClose={() => setAddOpen(false)} />
    </div>
  );
}
