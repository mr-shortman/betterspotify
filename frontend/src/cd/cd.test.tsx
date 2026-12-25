import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CdDrive, CdState, DesktopShell } from "../desktop/shell";
import { useLocale } from "../i18n";
import { usePrivateImportStore } from "../import/PrivateSwitch";
import type { DiscRelease } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { CdPage } from "./CdPage";
import { useRipper } from "./ripper";

const DISC = "I5l9cCSFccLKFEKS.7wqSZAorPU-";
const lossy = { codec: "aac", bitrate_kbps: 128, sample_rate: 44100, bit_depth: null, channels: 2, size_bytes: 1, lossless: false, flac: false };

function existing(id: number, lossless: boolean, isPrivate = false) {
  return {
    id, title: `Old ${id}`, artist: "Group", album: null, duration_s: 200, uploaded: false, private: isPrivate,
    source_audio: { ...lossy, lossless },
  };
}

function release(id: string, title: string): DiscRelease {
  return {
    id, title, artist: "Group", date: "1991-09-24", country: "US", disambiguation: null, disc: 2, has_cover: true,
    tracks: ["One", "Two", "Three"].map((name, index) => ({
      title: name,
      artist: index === 2 ? "Somebody" : "Group",
      recording_id: `recording-${index}`,
    })),
  };
}

/** Answers uploads at once, with the ids 101, 102, …; `known` by file name is what the library has. */
class FakeRequest {
  static sent: string[] = [];
  static known: Record<string, unknown> = {};
  static fails: string | null = null;
  upload = { onprogress: null };
  onload: (() => void) | null = null;
  onloadend: (() => void) | null = null;
  status = 0;
  statusText = "";
  responseText = "";
  private name = "";
  open(_method: string, url: string) {
    this.name = decodeURIComponent(url.split("file_name=")[1] ?? "");
  }
  setRequestHeader() {}
  abort() {}
  send() {
    FakeRequest.sent.push(this.name);
    this.status = FakeRequest.fails === null ? 201 : 409;
    this.responseText = JSON.stringify(
      FakeRequest.fails === null
        ? { id: 100 + Number(this.name.slice(0, 2)), existing_track: FakeRequest.known[this.name] ?? null }
        : { error: { code: FakeRequest.fails } },
    );
    queueMicrotask(() => {
      this.onload?.();
      this.onloadend?.();
    });
  }
}

let drive: { [Key in keyof CdDrive]: ReturnType<typeof vi.fn> };
const imported = vi.fn((_init?: RequestInit) => ({ job: {}, waiting: 0 }));

function insert(state: CdState): void {
  drive.getState.mockResolvedValue(state);
}

function server(releases: DiscRelease[] | Response, compared: unknown[] = [null, null, null]): void {
  mockFetch({
    "GET /api/auth/me": () => ({ id: 1, import_private: false }),
    [`GET /api/cds/${DISC}`]: () => releases,
    "GET /api/cds/covers/first": () => new Response(new Uint8Array([255, 216, 255])),
    "POST /api/cds/compare": () => compared,
    "POST /api/uploads/import": imported,
  });
}

const importsSent = () => imported.mock.calls.map(([init]) => JSON.parse(String(init?.body)) as unknown);

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  usePrivateImportStore.getState().reset();
  imported.mockClear();
  FakeRequest.sent = [];
  FakeRequest.known = {};
  FakeRequest.fails = null;
  vi.stubGlobal("XMLHttpRequest", FakeRequest);
  drive = {
    getState: vi.fn(),
    read: vi.fn(async () => ({ file: new Uint8Array([1]) })),
    cancel: vi.fn(),
    onProgress: vi.fn(() => () => undefined),
  };
  insert({ state: "disc", id: DISC, seconds: [200, 201, 202] });
  window.homejamDesktop = { cd: drive } as unknown as DesktopShell;
});

afterEach(() => {
  act(() => {
    useRipper.getState().cancel();
    useRipper.getState().dismiss();
  });
  cleanup();
  delete window.homejamDesktop;
  vi.unstubAllGlobals();
});

it("sends browsers and old shells to the current desktop app", () => {
  window.homejamDesktop = {} as DesktopShell;
  renderWithProviders(<CdPage />);
  expect(screen.getByText(/This version of the desktop app/)).toBeTruthy();
  cleanup();
  delete window.homejamDesktop;
  renderWithProviders(<CdPage />);
  expect(screen.getByText(/A browser cannot read CDs/)).toBeTruthy();
});

it("says what is wrong with the drive", async () => {
  insert({ state: "no_drive" });
  renderWithProviders(<CdPage />);
  expect(await screen.findByText(/No CD drive found/)).toBeTruthy();
});

it("imports a CD: new songs, replaced ones, and none that is lossless already", async () => {
  server([release("first", "Album"), release("second", "Reissue")], [null, existing(7, false), existing(8, true)]);
  FakeRequest.known = { "02 Second.flac": existing(7, false) };
  renderWithProviders(<CdPage />);
  expect(await screen.findByText("In the library already, gets replaced")).toBeTruthy();
  expect(screen.getByText("In the library already, stays as it is")).toBeTruthy();
  expect(screen.getAllByRole("option")).toHaveLength(2);
  fireEvent.change(screen.getByLabelText("Title of song 2"), { target: { value: "Second" } });
  // Not before the changed title is compared as well.
  expect(screen.getByRole("button", { name: "Import songs (2)" })).toHaveProperty("disabled", true);
  await waitFor(() => expect(screen.getByRole("button", { name: "Import songs (2)" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Import songs (2)" }));
  expect(await screen.findByText("Album: 2 of 2 songs imported")).toBeTruthy();
  expect(drive.read.mock.calls.map((call) => call[1])).toEqual([1, 2]);
  expect(drive.read.mock.calls[1]).toEqual([
    DISC,
    2,
    { title: "Second", artist: "Group", album: "Album", albumArtist: "Group", date: "1991", disc: "2", recordingId: "recording-1" },
    new Uint8Array([255, 216, 255]),
  ]);
  expect(importsSent()).toEqual([
    { private: false, only: [101], replace: [], keep: [] },
    { private: false, only: [102], replace: [102], keep: [] },
  ]);
});

it("keeps a private version next to a shared song", async () => {
  server([release("first", "Album")], [existing(7, false), existing(8, true), existing(9, true)]);
  FakeRequest.known = { "01 One.flac": existing(7, false) };
  renderWithProviders(<CdPage />);
  await screen.findByText("In the library already, gets replaced");
  fireEvent.click(screen.getByRole("checkbox", { name: "Private" }));
  expect(screen.getByText("In the library already, this becomes your private version")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Import songs (1)" }));
  await waitFor(() => expect(importsSent()).toEqual([{ private: true, only: [101], replace: [], keep: [101] }]));
});

it("lets the user fill in what MusicBrainz does not know", async () => {
  server([]);
  renderWithProviders(<CdPage />);
  expect(await screen.findByText(/MusicBrainz does not know this CD/)).toBeTruthy();
  expect(screen.getByText("Fill in the artist first.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Artist"), { target: { value: "Me" } });
  const start = () => screen.getByRole("button", { name: "Import songs (3)" });
  await waitFor(() => expect(start()).toHaveProperty("disabled", false));
  fireEvent.click(start());
  await waitFor(() => expect(FakeRequest.sent).toEqual(["01 Song 1.flac", "02 Song 2.flac", "03 Song 3.flac"]));
  expect(drive.read.mock.calls[0]?.[2]).toMatchObject({ title: "Song 1", artist: "Me", album: "", recordingId: "" });
});

it("goes on after a damaged song and reads only that one again", async () => {
  server([release("first", "Album")]);
  drive.read.mockResolvedValueOnce({ error: "read_failed" });
  renderWithProviders(<CdPage />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Import songs (3)" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Import songs (3)" }));
  expect(await screen.findByText(/The CD could not be read here/)).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Import the rest (1)" }));
  expect(await screen.findByText("Album: 3 of 3 songs imported")).toBeTruthy();
  expect(drive.read.mock.calls.map((call) => call[1])).toEqual([1, 2, 3, 1]);
});

const rip = {
  disc: DISC,
  album: "Album",
  cover: null,
  private: false,
  songs: [1, 2, 3].map((number) => ({
    number,
    known: null,
    tags: { title: `T${number}`, artist: "A", album: "", albumArtist: "A", date: "", disc: "", recordingId: "" },
  })),
};
const finished = () => waitFor(() => expect(useRipper.getState().active).toBe(false));

it("does not decide for the user when the library changed meanwhile", async () => {
  server([]);
  FakeRequest.known = { "01 T1.flac": existing(5, false) };
  useRipper.getState().start(rip);
  await finished();
  expect(useRipper.getState().states).toEqual({ 1: "review", 2: "done", 3: "done" });
  expect(imported).toHaveBeenCalledTimes(2);
});

it("counts a song that was imported before as done", async () => {
  server([]);
  FakeRequest.fails = "already_in_library";
  useRipper.getState().start(rip);
  await finished();
  expect(useRipper.getState().states).toEqual({ 1: "done", 2: "done", 3: "done" });
});

it("stops when the disc is gone or the server has no space", async () => {
  server([]);
  drive.read.mockResolvedValueOnce({ error: "disc_changed" });
  useRipper.getState().start(rip);
  await finished();
  expect(useRipper.getState().states).toEqual({ 1: "failed", 2: "waiting", 3: "waiting" });
  FakeRequest.fails = "storage_full";
  useRipper.getState().resume();
  await finished();
  expect(useRipper.getState().states[3]).toBe("waiting");
});

it("can be stopped and goes on where it was", async () => {
  server([]);
  let answer: (value: unknown) => void = () => undefined;
  drive.read.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  useRipper.getState().start(rip);
  await waitFor(() => expect(useRipper.getState().states[1]).toBe("reading"));
  useRipper.getState().cancel();
  expect(drive.cancel).toHaveBeenCalled();
  expect(useRipper.getState()).toMatchObject({ active: false, states: { 1: "waiting" } });
  answer({ error: "cancelled" });
  useRipper.getState().resume();
  await finished();
  expect(useRipper.getState().states).toEqual({ 1: "done", 2: "done", 3: "done" });
});
