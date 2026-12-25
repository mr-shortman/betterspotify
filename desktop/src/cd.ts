/** Reads audio CDs with `cd-paranoia` and packs every song with `flac`. The page of the server asks for one song after the other
 * and uploads it; nothing here knows the server. */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { mkdtemp, open, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SECTORS_PER_SECOND = 75;
const SECTOR_BYTES = 2352;
const WAV_HEADER_BYTES = 44;
/** cd-paranoia counts its progress in samples of 16 bit. */
const SECTOR_WORDS = SECTOR_BYTES / 2;
const QUERY_TIMEOUT_MS = 30_000;
const READ_TIMEOUT_MS = 30 * 60_000;
const MAX_TAG_LENGTH = 500;
/** A picture in a FLAC file has to be smaller than 16 MiB; the covers of the server are far below. */
const MAX_COVER_BYTES = 8 * 1024 ** 2;

export interface Disc {
  /** As MusicBrainz calculates it: https://musicbrainz.org/doc/Disc_ID_Calculation */
  id: string;
  tracks: { start: number; sectors: number }[];
}

export type DriveState =
  | { state: "disc"; id: string; seconds: number[] }
  | { state: "empty" | "no_drive" | "no_tools" | "no_access" | "unsupported" };

export type ReadError = "read_failed" | "disc_changed" | "cancelled" | "busy";
export type ReadResult = { file: Uint8Array } | { error: ReadError };

/** The names that the page may set, and how they are called in a FLAC file. */
const TAGS = {
  title: "TITLE",
  artist: "ARTIST",
  album: "ALBUM",
  albumArtist: "ALBUMARTIST",
  date: "DATE",
  disc: "DISCNUMBER",
  recordingId: "MUSICBRAINZ_TRACKID",
} as const;

class CdError extends Error {
  constructor(readonly code: ReadError | "no_tools" | "no_access" | "unsupported") {
    super(code);
  }
}

/** The table of contents that `cd-paranoia -Q` prints; null without audio tracks. */
export function parseToc(text: string): Disc | null {
  const rows = [...text.matchAll(/^\s*(\d+)\.\s+(\d+)\s+\[[^\]]+\]\s+(\d+)\s+\[/gm)];
  const tracks = rows.map((row) => ({ sectors: Number(row[2]), start: Number(row[3]) }));
  const last = tracks.at(-1);
  if (last === undefined) return null;
  // A CD that begins with data is for computers, its songs do not start with number 1.
  if (tracks.length > 99 || rows.some((row, index) => Number(row[1]) !== index + 1 || Number(row[2]) === 0)) {
    throw new CdError("unsupported");
  }
  const hex = (value: number, digits: number) => value.toString(16).toUpperCase().padStart(digits, "0");
  // The addresses on a disc begin 150 sectors before the first one that can be read.
  const offsets = [last.start + last.sectors, ...tracks.map((track) => track.start)].map((start) => hex(start + 150, 8));
  const toc = `01${hex(tracks.length, 2)}${offsets.join("")}`.padEnd(4 + 100 * 8, "0");
  const id = createHash("sha1").update(toc).digest("base64").replaceAll("+", ".").replaceAll("/", "_").replaceAll("=", "-");
  return { id, tracks };
}

/** `KEY=value` for `flac`, only with names that are known here. */
export function tagArguments(number: number, tags: unknown): string[] {
  const given = (typeof tags === "object" && tags !== null ? tags : {}) as Record<string, unknown>;
  const args = [`--tag=TRACKNUMBER=${number}`];
  for (const [name, key] of Object.entries(TAGS)) {
    const value = given[name];
    // Programs cannot take a zero byte in an argument.
    const text = typeof value === "string" ? value.replaceAll("\0", "").trim().slice(0, MAX_TAG_LENGTH) : "";
    if (text !== "") args.push(`--tag=${key}=${text}`);
  }
  return args;
}

function isPicture(data: unknown): data is Uint8Array {
  if (!(data instanceof Uint8Array) || data.length > MAX_COVER_BYTES) return false;
  const start = Buffer.from(data.subarray(0, 4)).toString("hex");
  return start.startsWith("ffd8ff") || start === "89504e47";
}

/** cd-paranoia also reports success for a file that ends early. */
async function isComplete(wav: string, sectors: number): Promise<boolean> {
  const file = await open(wav);
  try {
    const header = Buffer.alloc(WAV_HEADER_BYTES);
    const { bytesRead } = await file.read(header, 0, WAV_HEADER_BYTES, 0);
    const { size } = await file.stat();
    return (
      bytesRead === WAV_HEADER_BYTES &&
      header.toString("latin1", 0, 4) === "RIFF" &&
      header.readUInt16LE(22) === 2 &&
      header.readUInt32LE(24) === 44_100 &&
      header.readUInt16LE(34) === 16 &&
      size === WAV_HEADER_BYTES + sectors * SECTOR_BYTES
    );
  } finally {
    await file.close();
  }
}

export interface CdOptions {
  /** The folder with the programs that the AppImage brings; what is missing there comes from the system. */
  tools: string;
  /** For the files of one song. */
  temporary: string;
  /** Instead of looking for drives; `cd-paranoia` also reads the image of a CD (`.cue`). */
  device?: string | undefined;
  /** From 0 to 1, for the song that is being read. */
  onProgress: (number: number, done: number) => void;
}

interface Reading {
  child: ChildProcess | null;
  folder: string | null;
  cancelled: boolean;
}

export class CdReader {
  private reading: Reading | null = null;
  /** The end of the last `read`. */
  private ended: Promise<unknown> = Promise.resolve();
  /** The disc that was seen last. */
  private disc: Disc | null = null;

  constructor(private readonly options: CdOptions) {}

  async getState(): Promise<DriveState> {
    // The drive is busy, and the page must not think that the disc is gone.
    if (this.reading !== null && this.disc !== null) return this.describe(this.disc);
    const devices = await this.devices();
    if (devices.length === 0) return { state: "no_drive" };
    let problem: DriveState = { state: "empty" };
    for (const device of devices) {
      try {
        const disc = await this.query(device);
        if (disc !== null) return this.describe(disc);
      } catch (error) {
        const code = error instanceof CdError ? error.code : null;
        if (code === "no_tools" || code === "no_access" || code === "unsupported") problem = { state: code };
      }
    }
    return problem;
  }

  async read(discId: unknown, number: unknown, tags: unknown, cover: unknown): Promise<ReadResult> {
    // What was cancelled only has to clean up.
    if (this.reading?.cancelled) await this.ended;
    if (this.reading !== null) return { error: "busy" };
    const result = this.readNow(discId, number, tags, cover);
    this.ended = result;
    return result;
  }

  private async readNow(discId: unknown, number: unknown, tags: unknown, cover: unknown): Promise<ReadResult> {
    const reading: Reading = { child: null, folder: null, cancelled: false };
    this.reading = reading;
    try {
      const found = await this.find(String(discId));
      const track = found?.disc.tracks[Number(number) - 1];
      if (found === null || track === undefined) throw new CdError("disc_changed");
      reading.folder = await mkdtemp(join(this.options.temporary, "homejam-cd-"));
      if (reading.cancelled) throw new CdError("cancelled");
      const wav = join(reading.folder, "song.wav");
      const flac = join(reading.folder, "song.flac");
      try {
        await this.rip(found.device, Number(number), track, wav);
        if (!(await isComplete(wav, track.sectors))) throw new CdError("read_failed");
      } catch (error) {
        if (!reading.cancelled && (await this.find(found.disc.id)) === null) throw new CdError("disc_changed");
        throw error;
      }
      const picture = join(reading.folder, "cover");
      if (isPicture(cover)) await writeFile(picture, cover);
      await this.run("flac", [
        "--silent",
        "--best",
        "--verify",
        // The arguments are UTF-8 whatever the language of the system is.
        "--no-utf8-convert",
        ...tagArguments(Number(number), tags),
        ...(isPicture(cover) ? [`--picture=${picture}`] : []),
        `--output-name=${flac}`,
        wav,
      ]);
      return { file: await readFile(flac) };
    } catch (error) {
      if (reading.cancelled) return { error: "cancelled" };
      return { error: error instanceof CdError && error.code === "disc_changed" ? "disc_changed" : "read_failed" };
    } finally {
      this.clean(reading.folder);
      this.reading = null;
    }
  }

  /** Also when the app quits: everything here happens at once. */
  cancel(): void {
    if (this.reading === null) return;
    this.reading.cancelled = true;
    this.reading.child?.kill("SIGKILL");
    this.clean(this.reading.folder);
  }

  private clean(folder: string | null): void {
    if (folder !== null) rmSync(folder, { recursive: true, force: true });
  }

  private describe(disc: Disc): DriveState {
    return { state: "disc", id: disc.id, seconds: disc.tracks.map(({ sectors }) => Math.round(sectors / SECTORS_PER_SECOND)) };
  }

  private async devices(): Promise<string[]> {
    if (this.options.device) return [this.options.device];
    const names = await readdir("/dev").catch(() => []);
    return names.filter((name) => /^sr\d+$/.test(name)).sort().map((name) => `/dev/${name}`);
  }

  private async find(discId: string): Promise<{ device: string; disc: Disc } | null> {
    for (const device of await this.devices()) {
      const disc = await this.query(device).catch(() => null);
      if (disc?.id === discId) return { device, disc };
    }
    return null;
  }

  private async query(device: string): Promise<Disc | null> {
    const { code, output } = await this.start("cd-paranoia", ["-d", device, "-Q"], QUERY_TIMEOUT_MS);
    if (code === 0) {
      const disc = parseToc(output);
      this.disc = disc ?? this.disc;
      return disc;
    }
    if (/permission denied/i.test(output)) throw new CdError("no_access");
    // An empty drive is an error for cd-paranoia.
    return null;
  }

  private async rip(device: string, number: number, track: Disc["tracks"][number], wav: string): Promise<void> {
    let shown = 0;
    await this.run("cd-paranoia", ["-e", "-X", "-d", device, String(number), wav], (line) => {
      const position = /\[wrote\] @ (\d+)/.exec(line)?.[1];
      if (position === undefined) return;
      const done = Math.min(1, Math.max(0, (Number(position) / SECTOR_WORDS - track.start) / track.sectors));
      // It writes a line for every sector.
      if (done - shown < 0.01) return;
      shown = done;
      this.options.onProgress(number, done);
    });
  }

  private async run(tool: string, args: string[], onLine?: (line: string) => void): Promise<void> {
    if (this.reading?.cancelled) throw new CdError("cancelled");
    const { code } = await this.start(tool, args, READ_TIMEOUT_MS, onLine);
    if (code !== 0) throw new CdError("read_failed");
  }

  private start(
    tool: string,
    args: string[],
    timeout: number,
    onLine?: (line: string) => void,
  ): Promise<{ code: number | null; output: string }> {
    const own = join(this.options.tools, tool);
    return new Promise((resolve, reject) => {
      const child = spawn(existsSync(own) ? own : tool, args, {
        stdio: ["ignore", "ignore", "pipe"],
        timeout,
        killSignal: "SIGKILL",
        env: { ...process.env, LC_ALL: "C" },
      });
      if (this.reading !== null) this.reading.child = child;
      let output = "";
      let rest = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (text: string) => {
        if (onLine === undefined) {
          output += text;
          return;
        }
        const lines = (rest + text).split("\n");
        rest = lines.pop() ?? "";
        lines.forEach(onLine);
      });
      child.on("error", (error: NodeJS.ErrnoException) => reject(new CdError(error.code === "ENOENT" ? "no_tools" : "read_failed")));
      child.on("close", (code) => resolve({ code, output }));
    });
  }
}
