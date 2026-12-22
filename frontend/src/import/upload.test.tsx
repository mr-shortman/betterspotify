import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Upload } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { useToast } from "../ui/Toast";
import { droppedFiles, isAudioFile } from "./audioFiles";
import { ImportPage } from "./ImportPage";
import { usePrivateImportStore } from "./PrivateSwitch";
import { UploadPage } from "./UploadPage";
import { useUploader } from "./uploader";
import { useDropImport } from "./useDropImport";

function upload(id: number, overrides: Partial<Upload> = {}): Upload {
  return {
    id,
    file_name: `${id}.mp3`,
    file_size: 1000,
    title: `Song ${id}`,
    artist: "Artist",
    album: null,
    year: null,
    duration_s: 185,
    created_at: "2026-01-01T10:00:00Z",
    existing_track: null,
    ...overrides,
  };
}

const known = { id: 7, title: "Halo", artist: "Beyoncé", album: null, duration_s: 260, uploaded: false, private: false };

/** Stands in for the browser's request; the test answers it. */
class FakeRequest {
  static sent: FakeRequest[] = [];
  upload: { onprogress: ((event: { loaded: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  onloadend: (() => void) | null = null;
  status = 0;
  statusText = "";
  responseText = "";
  url = "";
  aborted = false;
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  send() {
    FakeRequest.sent.push(this);
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
    this.onloadend?.();
  }
  async answer(status: number, code = "") {
    this.status = status;
    this.responseText = JSON.stringify(code === "" ? {} : { error: { code } });
    await act(async () => {
      this.onload?.();
      this.onloadend?.();
      await Promise.resolve();
    });
  }
}

function file(name: string, size = 100): File {
  return new File(["x".repeat(size)], name);
}

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function DropTarget() {
  useDropImport();
  return null;
}

function renderPage() {
  return renderWithProviders(
    <>
      <DropTarget />
      <Routes>
        <Route path="/import/files" element={<UploadPage />} />
        <Route path="*" element={null} />
      </Routes>
      <LocationProbe />
    </>,
    { route: "/import/files" },
  );
}

beforeEach(() => {
  usePrivateImportStore.getState().reset();
  useLocale.setState({ locale: "en" });
  FakeRequest.sent = [];
  vi.stubGlobal("XMLHttpRequest", FakeRequest);
});

afterEach(() => {
  cleanup();
  useUploader.getState().cancel();
  vi.unstubAllGlobals();
});

describe("audio files", () => {
  it("knows music by its ending", () => {
    expect(isAudioFile(file("a.FLAC"))).toBe(true);
    expect(isAudioFile(file("cover.jpg"))).toBe(false);
    expect(isAudioFile(file("list.m3u"))).toBe(false);
    expect(isAudioFile(file("._a.mp3"))).toBe(false);
  });

  it("reads dropped folders completely", async () => {
    const fileEntry = (name: string) => ({
      isFile: true,
      isDirectory: false,
      file: (resolve: (value: File) => void) => resolve(file(name)),
    });
    const folder = (...parts: unknown[][]) => ({
      isFile: false,
      isDirectory: true,
      createReader: () => ({ readEntries: (resolve: (value: unknown[]) => void) => resolve(parts.shift() ?? []) }),
    });
    const root = folder([fileEntry("1.mp3")], [fileEntry("2.mp3"), folder([fileEntry("3.mp3")])]);
    const data = { files: [], items: [{ webkitGetAsEntry: () => root }] } as unknown as DataTransfer;
    expect((await droppedFiles(data)).map((entry) => entry.name)).toEqual(["1.mp3", "2.mp3", "3.mp3"]);
  });
});

describe("uploader", () => {
  it("sends three files at a time and keeps failed ones for another try", async () => {
    const files = [1, 2, 3, 4].map((id) => file(`${id}.mp3`));
    useUploader.getState().add(files);
    expect(FakeRequest.sent).toHaveLength(3);
    expect(FakeRequest.sent[0]!.url).toBe("/api/uploads?file_name=1.mp3");
    FakeRequest.sent[0]!.upload.onprogress?.({ loaded: 50 });
    expect(useUploader.getState().sentBytes).toBe(50);

    await FakeRequest.sent[0]!.answer(201);
    expect(FakeRequest.sent).toHaveLength(4);
    await FakeRequest.sent[1]!.answer(409, "already_in_library");
    await FakeRequest.sent[2]!.answer(400, "invalid_audio");
    await FakeRequest.sent[3]!.answer(201);
    expect(useUploader.getState()).toMatchObject({ active: false, finished: 4, known: 1, sentBytes: 400 });
    expect(useUploader.getState().failed.map((entry) => entry.file.name)).toEqual(["3.mp3"]);

    useUploader.getState().retry();
    expect(FakeRequest.sent[4]!.url).toContain("3.mp3");
    expect(useUploader.getState()).toMatchObject({ active: true, total: 1, finished: 0, failed: [] });
  });

  it("stops everything on cancel and can start again", async () => {
    useUploader.getState().add([1, 2, 3, 4].map((id) => file(`${id}.mp3`)));
    const old = [...FakeRequest.sent];
    useUploader.getState().cancel();
    expect(old.every((request) => request.aborted)).toBe(true);
    await act(async () => Promise.resolve());
    expect(FakeRequest.sent).toHaveLength(3);
    expect(useUploader.getState()).toMatchObject({ active: false, total: 0, failed: [] });
    useUploader.getState().add([file("5.mp3")]);
    await FakeRequest.sent[3]!.answer(201);
    expect(useUploader.getState()).toMatchObject({ active: false, total: 1, finished: 1 });
  });

  it("warns before the page closes only while it uploads", async () => {
    const leave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    useUploader.getState().add([file("1.mp3")]);
    expect(leave()).toBe(false);
    await FakeRequest.sent[0]!.answer(201);
    expect(leave()).toBe(true);
  });
});

describe("UploadPage", () => {
  it("imports new songs and only what the user decided about existing ones", async () => {
    let waiting = [
      upload(1),
      upload(2, { title: "Halo", existing_track: known }),
      upload(3, { title: "Second", existing_track: { ...known, id: 8, uploaded: true } }),
      upload(4, { title: "Third", existing_track: { ...known, id: 9 } }),
    ];
    const bodies: unknown[] = [];
    mockFetch({
      "GET /api/uploads": () => waiting,
      "POST /api/uploads/import": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        waiting = waiting.slice(3);
        return { job: { id: 1 }, waiting: 1 };
      },
    });
    renderPage();
    expect(await screen.findByRole("button", { name: "Import songs (1)" })).toBeTruthy();
    const group = (title: string) => within(screen.getByRole("group", { name: `What to do with ${title}` }));
    fireEvent.click(group("Halo").getByRole("button", { name: "Overwrite" }));
    fireEvent.click(group("Second").getByRole("button", { name: "Skip" }));
    fireEvent.click(screen.getByRole("button", { name: "Import songs (2)" }));
    await waitFor(() => expect(bodies).toEqual([{ replace: [2], keep: [], skip: [3] }]));
    // One song still needs its decision.
    await waitFor(() => expect(screen.queryByText("Song 1")).toBeNull());
    expect(screen.getByText("Third")).toBeTruthy();
    expect(useToast.getState().messages.at(-1)?.message).toBe(
      "Import started. Songs that wait for your decision: 1",
    );
    expect(screen.getByText("Decide first what happens with these songs.")).toBeTruthy();
    expect(screen.getByTestId("location").textContent).toBe("/import/files");
  });

  it("decides for all at once and opens the downloads when nothing is left", async () => {
    const bodies: unknown[] = [];
    mockFetch({
      "GET /api/uploads": () => [1, 2].map((id) => upload(id, { existing_track: known })),
      "POST /api/uploads/import": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { job: { id: 1 }, waiting: 0 };
      },
    });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Skip all" }));
    expect(screen.getByRole("button", { name: "Skip songs (2)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Overwrite all" }));
    fireEvent.click(screen.getByRole("button", { name: "Import songs (2)" }));
    await waitFor(() => expect(bodies).toEqual([{ replace: [1, 2], keep: [], skip: [] }]));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/import"));
  });

  it("keeps a private file next to a song of everybody instead of overwriting it", async () => {
    const bodies: unknown[] = [];
    mockFetch({
      "GET /api/auth/me": () => ({ id: 1, username: "ada", import_private: false }),
      "GET /api/uploads": () => [
        upload(1, { title: "Halo", existing_track: known }),
        upload(2, { title: "Mine", existing_track: { ...known, id: 8, private: true } }),
      ],
      "POST /api/uploads/import": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { job: { id: 1 }, waiting: 0 };
      },
    });
    renderPage();
    const toggle = await screen.findByRole("checkbox", { name: "Private" });
    fireEvent.click(await screen.findByRole("button", { name: "Overwrite all" }));
    expect(screen.getByRole("button", { name: "Import songs (2)" })).toBeTruthy();
    fireEvent.click(toggle);
    // "Overwrite" no longer counts for the song of everybody, only for the private one.
    expect(screen.getByRole("button", { name: "Import songs (1)" })).toBeTruthy();
    const halo = within(screen.getByRole("group", { name: "What to do with Halo" }));
    expect(halo.queryByRole("button", { name: "Overwrite" })).toBeNull();
    fireEvent.click(halo.getByRole("button", { name: "Keep as my private version" }));
    fireEvent.click(screen.getByRole("button", { name: "Import songs (2)" }));
    await waitFor(() => expect(bodies).toEqual([{ private: true, replace: [2], keep: [1], skip: [] }]));
  });

  it("uploads chosen files and shows what did not work", async () => {
    mockFetch({ "GET /api/uploads": () => [] });
    renderPage();
    const input = screen.getByLabelText("Choose files", { selector: "input" });
    fireEvent.change(input, { target: { files: [file("a.mp3"), file("b.mp3"), file("cover.jpg")] } });
    expect(await screen.findByText("Uploading 0 of 2")).toBeTruthy();
    await FakeRequest.sent[0]!.answer(400, "invalid_audio");
    await FakeRequest.sent[1]!.answer(409, "already_in_library");
    expect(screen.getByText("a.mp3: This is not a readable audio file.")).toBeTruthy();
    expect(screen.getByText("Skipped, because the library has the same file: 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByText("Skipped, because the library has the same file: 1")).toBeNull();
  });

  it("corrects details and removes a file", async () => {
    const calls: unknown[] = [];
    mockFetch({
      "GET /api/uploads": () => [upload(1)],
      "PATCH /api/uploads/1": (init) => {
        calls.push(JSON.parse(String(init?.body)));
        return upload(1);
      },
      "DELETE /api/uploads/1": () => {
        calls.push("deleted");
        return new Response(null, { status: 204 });
      },
    });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Edit details of Song 1" }));
    fireEvent.change(screen.getByLabelText("Artist"), { target: { value: "Someone" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls).toEqual([{ artist: "Someone" }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Remove Song 1" }));
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it("asks before all files are discarded", async () => {
    let discarded = 0;
    mockFetch({
      "GET /api/uploads": () => [upload(1)],
      "DELETE /api/uploads": () => {
        discarded += 1;
        return new Response(null, { status: 204 });
      },
    });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Discard all" }));
    expect(discarded).toBe(0);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Discard all" }));
    await waitFor(() => expect(discarded).toBe(1));
  });
});

describe("dropping files", () => {
  function drop(files: File[], types: string[]) {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: { files, items: [], types } });
    window.dispatchEvent(event);
    return event;
  }

  it("uploads music dropped on any page", async () => {
    mockFetch({ "GET /api/uploads": () => [] });
    renderWithProviders(
      <>
        <DropTarget />
        <LocationProbe />
      </>,
    );
    expect(drop([file("a.jpg")], ["text/uri-list", "Files"]).defaultPrevented).toBe(false);
    expect(drop([file("a.mp3")], ["Files"]).defaultPrevented).toBe(true);
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/import/files"));
    expect(FakeRequest.sent).toHaveLength(1);
  });
});

describe("ImportPage", () => {
  it("lists waiting uploads under what needs the user", async () => {
    mockFetch({ "GET /api/import/jobs": () => [], "GET /api/uploads": () => [upload(1), upload(2)] });
    renderWithProviders(<ImportPage />, { route: "/import" });
    expect(await screen.findByText("Songs uploaded, not imported yet: 2")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Needs you" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Review" }).getAttribute("href")).toBe("/import/files");
  });
});
