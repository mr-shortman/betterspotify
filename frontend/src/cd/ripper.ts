/** Reads the songs of a CD and brings them into the library one by one. Lives outside the page, so that it goes on while the
 * user looks at something else. */
import { create } from "zustand";
import { desktopShell, type CdTags } from "../desktop/shell";
import { sendFile } from "../import/uploader";
import { api, ApiError } from "../lib/api";
import type { UploadImportResult } from "../lib/types";

/** What happens with a song that the library has already; null when it is new. */
export interface Known {
  id: number;
  take: "replace" | "keep";
}

export interface RipSong {
  number: number;
  tags: CdTags;
  known: Known | null;
}

export interface Rip {
  disc: string;
  album: string;
  songs: RipSong[];
  cover: Uint8Array | null;
  private: boolean | undefined;
}

/** `review`: it waits under "Own music", because the library changed since the user decided. */
export type SongState = "waiting" | "reading" | "uploading" | "done" | "review" | "failed";

interface RipperState {
  rip: Rip | null;
  active: boolean;
  states: Record<number, SongState>;
  errors: Record<number, unknown>;
  /** From 0 to 1, of the song that is being read. */
  progress: number;
  start: (rip: Rip) => void;
  /** Once more for everything that is not in the library yet. */
  resume: () => void;
  cancel: () => void;
  /** The offline mode is on. */
  interrupt: () => void;
  /** Forget the result. */
  dismiss: () => void;
}

const EMPTY = { rip: null, active: false, states: {}, errors: {}, progress: 0 };

const READ_ERRORS = {
  read_failed: "cd_read_failed",
  busy: "cd_read_failed",
  disc_changed: "cd_changed",
  cancelled: "cancelled",
} as const;

function codeOf(error: unknown): string {
  return error instanceof ApiError ? error.code : "";
}

export function unfinished(rip: Rip, states: Record<number, SongState>): RipSong[] {
  return rip.songs.filter(({ number }) => states[number] !== "done" && states[number] !== "review");
}

export const useRipper = create<RipperState>((set, get) => {
  /** Grows with every start and cancel: what belongs to an earlier one no longer counts. */
  let round = 0;
  const requests = new Set<XMLHttpRequest>();

  function mark(number: number, state: SongState, error?: unknown): void {
    set(({ states, errors }) => ({ states: { ...states, [number]: state }, errors: { ...errors, [number]: error } }));
  }

  async function upload({ private: isPrivate }: Rip, { number, tags, known }: RipSong, data: BlobPart): Promise<SongState> {
    const name = `${String(number).padStart(2, "0")} ${tags.title}.flac`;
    try {
      const { id, existing_track: existing } = await sendFile(new File([data], name), () => undefined, requests);
      if ((existing?.id ?? null) !== (known?.id ?? null)) return "review";
      const ids = (take: Known["take"]) => (known?.take === take ? [id] : []);
      const { job } = await api.post<UploadImportResult>("/api/uploads/import", {
        private: isPrivate,
        only: [id],
        replace: ids("replace"),
        keep: ids("keep"),
      });
      return job === null ? "review" : "done";
    } catch (error) {
      // The same CD was read before.
      if (codeOf(error) === "already_in_library") return "done";
      throw error;
    }
  }

  async function run(rip: Rip, songs: RipSong[]): Promise<void> {
    const drive = desktopShell()?.cd;
    if (drive === undefined) return;
    round += 1;
    const own = round;
    /** Without the server or the disc the next songs would fail as well. */
    let stopped = false;
    let uploading: Promise<void> = Promise.resolve();
    set(({ states }) => ({
      rip,
      active: true,
      progress: 0,
      states: { ...states, ...Object.fromEntries(songs.map(({ number }) => [number, "waiting" as const])) },
      errors: {},
    }));
    const stopListening = drive.onProgress((_number, progress) => {
      if (own === round) set({ progress });
    });
    try {
      for (const song of songs) {
        if (stopped || own !== round) break;
        set({ progress: 0 });
        mark(song.number, "reading");
        const result = await drive
          .read(rip.disc, song.number, song.tags, rip.cover)
          .catch(() => ({ error: "read_failed" }) as const);
        if (own !== round) break;
        if ("error" in result) {
          mark(song.number, "failed", new ApiError(0, READ_ERRORS[result.error], "The CD could not be read"));
          stopped = result.error !== "read_failed";
          continue;
        }
        mark(song.number, "uploading");
        // The next song is read meanwhile, but never more than one waits in memory.
        await uploading;
        if (own !== round) break;
        uploading = upload(rip, song, result.file).then(
          (state) => {
            if (own === round) mark(song.number, state);
          },
          (error: unknown) => {
            if (own !== round) return;
            mark(song.number, "failed", error);
            stopped ||= ["offline", "not_authenticated", "storage_full"].includes(codeOf(error));
          },
        );
      }
      await uploading;
    } finally {
      stopListening();
      if (own === round) set({ active: false });
    }
  }

  function stop(): void {
    round += 1;
    desktopShell()?.cd?.cancel();
    for (const request of [...requests]) request.abort();
  }

  return {
    ...EMPTY,
    start: (rip) => {
      if (get().active) return;
      set(EMPTY);
      void run(rip, rip.songs);
    },
    resume: () => {
      const { rip, active, states } = get();
      if (rip !== null && !active) void run(rip, unfinished(rip, states));
    },
    cancel: () => {
      stop();
      set(({ states }) => ({
        active: false,
        states: Object.fromEntries(
          Object.entries(states).map(([number, state]) => [
            number,
            state === "reading" || state === "uploading" ? "waiting" : state,
          ]),
        ),
      }));
    },
    interrupt: () => {
      if (get().active) get().cancel();
    },
    dismiss: () => {
      if (!get().active) set(EMPTY);
    },
  };
});
