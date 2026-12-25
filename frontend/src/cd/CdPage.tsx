/** `/import/cd`: what is on the CD in the drive of this computer, and its way into the library. Only the desktop app for Linux can
 * read one. */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Disc3, RotateCcw, X } from "lucide-react";
import { Link } from "react-router";
import { desktopShell, type CdDrive, type CdState } from "../desktop/shell";
import { defineMessages, translator, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { PrivateSwitch, usePrivateImport } from "../import/PrivateSwitch";
import { ProgressBar } from "../import/ProgressBar";
import { api } from "../lib/api";
import { formatDuration } from "../lib/format";
import type { DiscRelease, ExistingSong } from "../lib/types";
import { useDebounced } from "../lib/useDebounced";
import { AudioQuality } from "../tracks/AudioQuality";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { unfinished, useRipper, type Known, type Rip, type RipSong, type SongState } from "./ripper";

/** How often an empty drive is asked. A disc that lies in it is left alone. */
const POLL_MS = 3000;

const messages = defineMessages({
  en: {
    title: "Import a CD",
    onlyDesktop: "A browser cannot read CDs. Open this page in the desktop app for Linux.",
    oldDesktop: "This version of the desktop app cannot read CDs. That needs a current one for Linux.",
    empty: "Insert an audio CD.",
    no_drive: "No CD drive found. Connect one to this computer.",
    no_tools: "The programs cd-paranoia and flac are missing on this computer.",
    no_access: "This user may not read the CD drive.",
    unsupported: "This CD begins with data and cannot be read.",
    lookingUp: "Asking MusicBrainz what this is…",
    unknown: "MusicBrainz does not know this CD. Fill in what you know.",
    lookupFailed: "{error} You can fill in the details yourself.",
    again: "Look up again",
    edition: "Edition",
    album: "Album",
    artist: "Artist",
    year: "Year",
    songTitle: "Title of song {number}",
    songArtist: "Artist of song {number}",
    songName: "Song {number}",
    take: "Import song {number}",
    replace: "In the library already, gets replaced",
    keep: "In the library already, this becomes your private version",
    skip: "In the library already, stays as it is",
    replaceHint: "Replacing changes the sound for everybody and removes a cut. Likes, playlists and history stay.",
    needArtist: "Fill in the artist first.",
    start: "Import songs ({count})",
    running: "Importing {album}",
    unnamed: "CD",
    finished: "{album}: {done} of {total} songs imported",
    background: "You can go on using the app meanwhile.",
    stop: "Stop",
    resume: "Import the rest ({count})",
    another: "Another CD",
    waiting: "Waiting",
    reading: "Reading",
    uploading: "Uploading",
    done: "Imported",
    review: "Waits for your decision under “Own music”",
    ownMusic: "Own music",
    failed: "Not imported",
  },
  de: {
    title: "CD einlesen",
    onlyDesktop: "Ein Browser kann keine CDs lesen. Öffne diese Seite in der Desktop-App für Linux.",
    oldDesktop: "Diese Version der Desktop-App kann keine CDs lesen. Dafür brauchst du eine aktuelle für Linux.",
    empty: "Leg eine Audio-CD ein.",
    no_drive: "Kein CD-Laufwerk gefunden. Schließ eins an diesen Computer an.",
    no_tools: "Auf diesem Computer fehlen die Programme cd-paranoia und flac.",
    no_access: "Dieser Benutzer darf das CD-Laufwerk nicht lesen.",
    unsupported: "Diese CD beginnt mit Daten und lässt sich nicht einlesen.",
    lookingUp: "MusicBrainz wird gefragt, was das ist…",
    unknown: "MusicBrainz kennt diese CD nicht. Trag ein, was du weißt.",
    lookupFailed: "{error} Du kannst die Angaben selbst eintragen.",
    again: "Noch einmal nachschlagen",
    edition: "Ausgabe",
    album: "Album",
    artist: "Künstler",
    year: "Jahr",
    songTitle: "Titel von Song {number}",
    songArtist: "Künstler von Song {number}",
    songName: "Titel {number}",
    take: "Song {number} importieren",
    replace: "Schon in der Bibliothek, wird ersetzt",
    keep: "Schon in der Bibliothek, das hier wird deine private Version",
    skip: "Schon in der Bibliothek, bleibt wie er ist",
    replaceHint: "Ersetzen ändert den Klang für alle und entfernt einen Schnitt. Likes, Playlists und Verlauf bleiben.",
    needArtist: "Trag zuerst den Künstler ein.",
    start: "Songs einlesen ({count})",
    running: "{album} wird eingelesen",
    unnamed: "CD",
    finished: "{album}: {done} von {total} Songs importiert",
    background: "Du kannst die App währenddessen weiter benutzen.",
    stop: "Anhalten",
    resume: "Rest einlesen ({count})",
    another: "Andere CD",
    waiting: "Wartet",
    reading: "Wird gelesen",
    uploading: "Wird hochgeladen",
    done: "Importiert",
    review: "Wartet unter „Eigene Musik“ auf deine Entscheidung",
    ownMusic: "Eigene Musik",
    failed: "Nicht importiert",
  },
});

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="card flex items-center gap-4">
      <Disc3 size={28} aria-hidden="true" className="shrink-0 text-accent" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

const coverUrl = (release: DiscRelease) => `/api/cds/covers/${release.id}`;

/** For the files; without it the songs have no cover. */
async function loadCover(release: DiscRelease | null): Promise<Uint8Array | null> {
  if (!release?.has_cover) return null;
  try {
    const answer = await fetch(coverUrl(release), { credentials: "same-origin" });
    return answer.ok ? new Uint8Array(await answer.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

function describe(release: DiscRelease): string {
  return [release.title, release.date, release.country, release.disambiguation].filter(Boolean).join(" · ");
}

function DiscCover({ release }: { release: DiscRelease | null }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="grid size-32 shrink-0 place-items-center overflow-hidden rounded-2xl bg-surface-raised">
      {release?.has_cover && !failed ? (
        <img src={coverUrl(release)} alt="" className="size-full object-cover" onError={() => setFailed(true)} />
      ) : (
        <Disc3 size={40} aria-hidden="true" className="text-text-muted" />
      )}
    </div>
  );
}

interface SongFields {
  title: string;
  artist: string;
}

/** Starts anew with every disc and edition. */
function DiscForm({ disc, seconds, release }: { disc: string; seconds: number[]; release: DiscRelease | null }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const start = useRipper((state) => state.start);
  const isPrivate = usePrivateImport();
  const [album, setAlbum] = useState(release?.title ?? "");
  const [albumArtist, setAlbumArtist] = useState(release?.artist ?? "");
  const [year, setYear] = useState(release?.date?.slice(0, 4) ?? "");
  const [songs, setSongs] = useState<SongFields[]>(() =>
    seconds.map((_, index) => {
      const track = release?.tracks[index];
      // An empty artist is the one of the album.
      return { title: track?.title ?? "", artist: track === undefined || track.artist === release?.artist ? "" : track.artist };
    }),
  );
  const [chosen, setChosen] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [starting, setStarting] = useState(false);

  const named = useMemo(
    () =>
      songs.map((song, index) => ({
        // Not with `t`, which is another one every time.
        title: song.title.trim() || translator(messages, locale)("songName", { number: index + 1 }),
        artist: song.artist.trim() || albumArtist.trim(),
        duration_s: seconds[index] ?? 0,
        recording_id: release?.tracks[index]?.recording_id ?? null,
      })),
    [songs, albumArtist, seconds, release, locale],
  );
  const asked = useDebounced(named, 400);
  const library = useQuery({
    // Changes of the library count here as well.
    queryKey: ["tracks", "cd", asked],
    queryFn: () => api.post<(ExistingSong | null)[]>("/api/cds/compare", { songs: asked }),
    placeholderData: keepPreviousData,
  });

  const rows = named.map((song, index) => {
    const existing = library.data?.[index] ?? null;
    const taken = chosen.get(index) ?? (existing === null || existing.source_audio?.lossless !== true);
    // A private file never replaces what others hear.
    const known: Known | null =
      existing === null ? null : { id: existing.id, take: isPrivate && !existing.private ? "keep" : "replace" };
    return { song, existing, taken, known };
  });
  const taken = rows.filter((row) => row.taken);
  const missingArtist = named.some((song) => song.artist === "");
  // The decision about a song has to be the one that is on the screen.
  const settled = asked === named && library.isSuccess && !library.isPlaceholderData;

  function change(index: number, fields: Partial<SongFields>): void {
    setSongs((current) => current.map((song, place) => (place === index ? { ...song, ...fields } : song)));
  }

  async function handleStart(): Promise<void> {
    setStarting(true);
    const picked = rows.flatMap(({ song, known, taken: isTaken }, index): RipSong[] =>
      isTaken
        ? [
            {
              number: index + 1,
              known,
              tags: {
                title: song.title,
                artist: song.artist,
                album: album.trim(),
                albumArtist: albumArtist.trim(),
                date: year.trim(),
                disc: String(release?.disc ?? ""),
                recordingId: song.recording_id ?? "",
              },
            },
          ]
        : [],
    );
    start({ disc, album: album.trim(), songs: picked, cover: await loadCover(release), private: isPrivate });
  }

  return (
    <>
      <div className="flex flex-wrap items-start gap-5">
        <DiscCover key={release?.id} release={release} />
        <div className="grid min-w-60 flex-1 grid-cols-[1fr_7rem] gap-3">
          <label className="col-span-2 block text-sm font-medium">
            {t("album")}
            <input className="field mt-1.5" maxLength={300} value={album} onChange={(event) => setAlbum(event.target.value)} />
          </label>
          <label className="block text-sm font-medium">
            {t("artist")}
            <input
              className="field mt-1.5"
              maxLength={300}
              value={albumArtist}
              onChange={(event) => setAlbumArtist(event.target.value)}
            />
          </label>
          <label className="block text-sm font-medium">
            {t("year")}
            <input
              className="field mt-1.5"
              inputMode="numeric"
              maxLength={4}
              value={year}
              onChange={(event) => setYear(event.target.value.replace(/\D/g, ""))}
            />
          </label>
        </div>
      </div>

      <ol className="space-y-2">
        {rows.map(({ song, existing, taken: isTaken, known }, index) => {
          const number = index + 1;
          return (
            <li key={number} className="card flex items-center gap-3 py-3!">
              <input
                type="checkbox"
                className="size-5 shrink-0 accent-accent"
                aria-label={t("take", { number })}
                checked={isTaken}
                onChange={(event) => setChosen(new Map(chosen).set(index, event.target.checked))}
              />
              <span className="w-6 shrink-0 text-right text-text-muted tabular-nums">{number}</span>
              <div className={`min-w-0 flex-1 space-y-1.5 ${isTaken ? "" : "opacity-60"}`}>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    className="field"
                    aria-label={t("songTitle", { number })}
                    placeholder={t("songName", { number })}
                    maxLength={300}
                    value={songs[index]?.title ?? ""}
                    onChange={(event) => change(index, { title: event.target.value })}
                  />
                  <input
                    className="field"
                    aria-label={t("songArtist", { number })}
                    placeholder={albumArtist}
                    maxLength={300}
                    value={songs[index]?.artist ?? ""}
                    onChange={(event) => change(index, { artist: event.target.value })}
                  />
                </div>
                {existing !== null && known !== null && (
                  <div className="px-1 text-sm">
                    <p className={isTaken ? "font-medium text-accent" : "text-text-muted"}>{t(isTaken ? known.take : "skip")}</p>
                    <p className="text-text-muted wrap-anywhere">
                      {[existing.title, existing.artist, existing.album].filter(Boolean).join(" · ")}
                    </p>
                    <AudioQuality audio={existing} />
                  </div>
                )}
              </div>
              <span className="shrink-0 text-sm text-text-muted tabular-nums">{formatDuration(song.duration_s)}</span>
            </li>
          );
        })}
      </ol>

      {library.isError && <LookupError error={library.error} />}
      {taken.some(({ known, existing }) => known?.take === "replace" && !existing?.private) && (
        <p className="text-sm text-text-muted">{t("replaceHint")}</p>
      )}
      {missingArtist && <p className="text-sm font-medium text-accent">{t("needArtist")}</p>}
      <div className="sticky bottom-0 z-20 flex flex-wrap justify-end gap-2">
        <PrivateSwitch className="shadow-float" />
        <Button
          variant="primary"
          size="lg"
          className="shadow-float"
          disabled={taken.length === 0 || missingArtist || !settled || starting}
          onClick={() => void handleStart()}
        >
          {t("start", { count: taken.length })}
        </Button>
      </div>
    </>
  );
}

function LookupError({ error }: { error: unknown }) {
  const locale = useLocale((state) => state.locale);
  return (
    <p role="alert" className="text-sm text-danger">
      {errorMessage(error, locale)}
    </p>
  );
}

function InsertedDisc({ disc, seconds }: { disc: string; seconds: number[] }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [edition, setEdition] = useState<string | null>(null);
  const releases = useQuery({
    queryKey: ["cd", "releases", disc, seconds.length],
    queryFn: () => api.get<DiscRelease[]>(`/api/cds/${disc}?tracks=${seconds.length}`),
    staleTime: Infinity,
    retry: false,
  });
  // Also while it is asked again after an error.
  if (releases.isFetching) {
    return (
      <div className="flex items-center gap-3 text-text-muted">
        <Spinner /> {t("lookingUp")}
      </div>
    );
  }
  const found = releases.data ?? [];
  const release = found.find((entry) => entry.id === edition) ?? found[0] ?? null;
  return (
    <>
      {release === null && (
        <Notice>
          <p>{releases.isError ? t("lookupFailed", { error: errorMessage(releases.error, locale) }) : t("unknown")}</p>
          {releases.isError && (
            <Button size="sm" className="mt-2" onClick={() => void releases.refetch()}>
              <RotateCcw size={14} aria-hidden="true" />
              {t("again")}
            </Button>
          )}
        </Notice>
      )}
      {found.length > 1 && (
        <label className="block text-sm font-medium">
          {t("edition")}
          <select className="field mt-1.5" value={release?.id} onChange={(event) => setEdition(event.target.value)}>
            {found.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {describe(entry)}
              </option>
            ))}
          </select>
        </label>
      )}
      <DiscForm key={release?.id} disc={disc} seconds={seconds} release={release} />
    </>
  );
}

function StateMark({ state }: { state: SongState }) {
  if (state === "done") return <Check size={20} aria-hidden="true" className="shrink-0 text-accent" />;
  if (state === "failed") return <X size={20} aria-hidden="true" className="shrink-0 text-danger" />;
  if (state === "reading" || state === "uploading") return <Spinner />;
  return <Disc3 size={20} aria-hidden="true" className="shrink-0 text-text-muted" />;
}

function Running({ rip }: { rip: Rip }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const { active, states, errors, progress, cancel, resume, dismiss } = useRipper();
  const left = unfinished(rip, states);
  const album = rip.album || t("unnamed");
  const ready = rip.songs.length - left.length;
  const read = rip.songs.filter(({ number }) => ["uploading", "done", "review", "failed"].includes(states[number] ?? "")).length;
  return (
    <>
      <section className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-semibold">
              {active ? t("running", { album }) : t("finished", { album, done: ready, total: rip.songs.length })}
            </p>
            {active && <p className="text-sm text-text-muted">{t("background")}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {active && <Button onClick={cancel}>{t("stop")}</Button>}
            {!active && left.length > 0 && (
              <Button variant="primary" onClick={resume}>
                {t("resume", { count: left.length })}
              </Button>
            )}
            {!active && <Button onClick={dismiss}>{t("another")}</Button>}
          </div>
        </div>
        {active && <ProgressBar value={(read + (read < rip.songs.length ? progress : 0)) / rip.songs.length} />}
      </section>
      <ol className="space-y-2">
        {rip.songs.map(({ number, tags }) => {
          const state = states[number] ?? "waiting";
          return (
            <li key={number} className="card flex items-center gap-3 py-3!">
              <span className="w-6 shrink-0 text-right text-text-muted tabular-nums">{number}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{tags.title}</p>
                <p className={`text-sm ${state === "failed" ? "text-danger" : "text-text-muted"}`}>
                  {state === "failed" ? `${t("failed")}: ${errorMessage(errors[number], locale)}` : t(state)}
                </p>
              </div>
              {state === "review" && (
                <Link className="chip" to="/import/files">
                  {t("ownMusic")}
                </Link>
              )}
              <StateMark state={state} />
            </li>
          );
        })}
      </ol>
    </>
  );
}

function Drive({ drive }: { drive: CdDrive }) {
  const t = useT(messages);
  const state = useQuery<CdState>({
    queryKey: ["cd", "state"],
    queryFn: () => drive.getState(),
    // Works without a network.
    networkMode: "always",
    refetchInterval: (query) => (query.state.data?.state === "disc" ? false : POLL_MS),
    gcTime: 0,
  });
  if (state.data === undefined) return <Spinner />;
  if (state.data.state !== "disc") return <Notice>{t(state.data.state)}</Notice>;
  return <InsertedDisc key={state.data.id} disc={state.data.id} seconds={state.data.seconds} />;
}

export function CdPage() {
  const t = useT(messages);
  const queryClient = useQueryClient();
  const rip = useRipper((state) => state.rip);
  const shell = desktopShell();

  useEffect(
    () => () => {
      // What is done is in the downloads.
      const { rip: last, active, states, dismiss } = useRipper.getState();
      if (last !== null && !active && unfinished(last, states).length === 0) dismiss();
    },
    [],
  );

  return (
    <div className="page max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>{t("title")}</h1>
        {shell?.cd !== undefined && rip === null && (
          <Button variant="ghost" onClick={() => void queryClient.invalidateQueries({ queryKey: ["cd", "state"] })}>
            <RotateCcw size={18} aria-hidden="true" />
            {t("another")}
          </Button>
        )}
      </div>
      {shell?.cd === undefined ? (
        <Notice>{t(shell === undefined ? "onlyDesktop" : "oldDesktop")}</Notice>
      ) : rip !== null ? (
        <Running rip={rip} />
      ) : (
        <Drive drive={shell.cd} />
      )}
    </div>
  );
}
