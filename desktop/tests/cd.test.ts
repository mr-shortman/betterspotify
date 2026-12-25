import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CdReader, parseToc, tagArguments } from "../src/cd.js";

const SECTOR_BYTES = 2352;

describe("parseToc", () => {
  it("calculates the id of MusicBrainz", () => {
    // The example of https://musicbrainz.org/doc/Disc_ID_Calculation, whose addresses include the 150 sectors before the first one.
    const starts = [150, 15363, 32314, 46592, 63414, 80489];
    const rows = starts.map((start, index) => {
      const sectors = (starts[index + 1] ?? 95462) - start;
      return `  ${index + 1}.    ${sectors} [03:22.63]    ${start - 150} [00:00.00]    no   no  2`;
    });
    const disc = parseToc(["Table of contents (audio tracks only):", ...rows, "TOTAL  95312 [21:10.62]"].join("\n"));
    expect(disc?.id).toBe("49HHV7Eb8UKF3aQiNmu1GR8vKTY-");
    expect(disc?.tracks[1]).toEqual({ start: 15213, sectors: 16951 });
  });

  it("knows an empty drive and refuses discs that begin with data", () => {
    expect(parseToc("Unable to open cdrom drive")).toBeNull();
    expect(() => parseToc("  2.   225 [00:03.00]    0 [00:00.00]  no   no  2")).toThrow("unsupported");
  });
});

it("passes only known tags to flac", () => {
  expect(tagArguments(3, { title: " Größe\0 ", album: "", artist: 5, evil: "x", recordingId: "id" })).toEqual([
    "--tag=TRACKNUMBER=3",
    "--tag=TITLE=Größe",
    "--tag=MUSICBRAINZ_TRACKID=id",
  ]);
  expect(tagArguments(1, null)).toEqual(["--tag=TRACKNUMBER=1"]);
});

describe("CdReader with programs that behave like the real ones", () => {
  let folder: string;
  const progress = vi.fn();

  function program(name: string, script: string): void {
    const path = join(folder, "tools", name);
    writeFileSync(path, `#!/bin/sh\n${script}\n`);
    chmodSync(path, 0o755);
  }

  function reader(): CdReader {
    const options = { tools: join(folder, "tools"), temporary: join(folder, "tmp"), device: "drive", onProgress: progress };
    return new CdReader(options);
  }

  /** `sectors` is what the program delivers for a song of two sectors. */
  function drive(sectors = 2, before = ""): void {
    const header = Buffer.alloc(44);
    header.write("RIFF");
    header.writeUInt16LE(2, 22);
    header.writeUInt32LE(44_100, 24);
    header.writeUInt16LE(16, 34);
    writeFileSync(join(folder, "song.wav"), Buffer.concat([header, Buffer.alloc(sectors * SECTOR_BYTES)]));
    program(
      "cd-paranoia",
      `if [ "$3" = "-Q" ]; then cat "${folder}/toc" >&2; exit; fi
       ${before}
       echo '##: -2 [wrote] @ 1176' >&2
       cp "${folder}/song.wav" "$6"`,
    );
  }

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "homejam-test-"));
    mkdirSync(join(folder, "tools"));
    mkdirSync(join(folder, "tmp"));
    writeFileSync(join(folder, "toc"), "  1.  2 [00:00.02]  0 [00:00.00]  no  no  2\n");
    // Writes what it was called with instead of music.
    program("flac", `for arg; do case "$arg" in --output-name=*) out=\${arg#*=};; esac; done; printf '%s\\n' "$@" > "$out"`);
    progress.mockClear();
  });

  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  async function discId(cd: CdReader): Promise<string> {
    const found = await cd.getState();
    return found.state === "disc" ? found.id : found.state;
  }

  it("reads a song and leaves nothing behind", async () => {
    drive();
    const cd = reader();
    const result = await cd.read(await discId(cd), 1, { title: "One" }, Uint8Array.of(0xff, 0xd8, 0xff, 0));
    expect("file" in result && Buffer.from(result.file).toString()).toMatch(/--tag=TITLE=One\n--picture=.*cover\n/);
    expect(progress).toHaveBeenCalledWith(1, 0.5);
    expect(readdirSync(join(folder, "tmp"))).toEqual([]);
  });

  it("does not take a song that ends early", async () => {
    drive(1);
    const cd = reader();
    expect(await cd.read(await discId(cd), 1, {}, null)).toEqual({ error: "read_failed" });
  });

  it("notices another disc before and while it reads", async () => {
    drive(2, `rm "${folder}/toc"; exit 1`);
    const cd = reader();
    const id = await discId(cd);
    expect(await cd.read("another", 1, {}, null)).toEqual({ error: "disc_changed" });
    expect(await cd.read(id, 2, {}, null)).toEqual({ error: "disc_changed" });
    expect(await cd.read(id, 1, {}, null)).toEqual({ error: "disc_changed" });
  });

  it("stops at once and can go on afterwards", async () => {
    drive(2, `echo reading > "${folder}/started"; [ -e "${folder}/fast" ] || exec sleep 60`);
    const cd = reader();
    const id = await discId(cd);
    const first = cd.read(id, 1, {}, null);
    await vi.waitFor(() => expect(readFileSync(join(folder, "started"), "utf8")).toBe("reading\n"));
    expect(await cd.getState()).toEqual({ state: "disc", id, seconds: [0] });
    expect(await cd.read(id, 1, {}, null)).toEqual({ error: "busy" });
    writeFileSync(join(folder, "fast"), "");
    cd.cancel();
    const second = cd.read(id, 1, {}, null);
    expect(await first).toEqual({ error: "cancelled" });
    expect(await second).toHaveProperty("file");
    expect(readdirSync(join(folder, "tmp"))).toEqual([]);
  });

  it("tells why there is no disc", async () => {
    program("cd-paranoia", "echo 'Unable to open cdrom drive' >&2; exit 1");
    expect(await reader().getState()).toEqual({ state: "empty" });
    program("cd-paranoia", "echo 'open (/dev/sr0): Permission denied' >&2; exit 1");
    expect(await reader().getState()).toEqual({ state: "no_access" });
  });
});

const installed = ["cd-paranoia", "flac"].every((tool) => spawnSync(tool, ["--version"]).error === undefined);

it.runIf(installed)("reads the image of a CD with the real programs", async () => {
  const folder = mkdtempSync(join(tmpdir(), "homejam-test-"));
  try {
    const sectors = [300, 450];
    const samples = Buffer.alloc((sectors[0]! + sectors[1]!) * SECTOR_BYTES);
    for (let index = 0; index < samples.length; index += 2) samples.writeInt16LE((index * 7919) % 20_000, index);
    writeFileSync(join(folder, "disc.bin"), samples);
    const image = 'FILE "disc.bin" BINARY\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n  TRACK 02 AUDIO\n    INDEX 01 00:04:00\n';
    writeFileSync(join(folder, "disc.cue"), image);
    const cd = new CdReader({ tools: "", temporary: folder, device: join(folder, "disc.cue"), onProgress: () => undefined });
    const found = await cd.getState();
    expect(found).toMatchObject({ state: "disc", seconds: [4, 6] });
    const result = await cd.read(found.state === "disc" && found.id, 2, { title: "Größe" }, null);
    if (!("file" in result)) throw new Error(result.error);
    const decoded = spawnSync("flac", ["--decode", "--silent", "--stdout", "--force-raw-format", "--endian=little", "--sign=signed", "-"], {
      input: result.file,
      maxBuffer: samples.length,
    });
    expect(decoded.stdout.equals(samples.subarray(sectors[0]! * SECTOR_BYTES))).toBe(true);
    expect(Buffer.from(result.file).includes("TITLE=Größe")).toBe(true);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 30_000);
