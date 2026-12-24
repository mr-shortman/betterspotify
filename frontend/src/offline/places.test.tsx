import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadFolder } from "../../pwaCaching";
import type { DesktopShell } from "../desktop/shell";
import { useLocale } from "../i18n";
import { useConnection } from "../lib/connection";
import { installFakeCaches, type FakeCaches } from "../test/fakeCaches";
import { FakeFolder, installFakeFolders } from "../test/fakeFolders";
import { renderWithProviders } from "../test/render";
import { DownloadPlace, FolderAccessBanner } from "./DownloadPlace";
import type { OfflineSource } from "./files";
import { AUDIO_CACHE, chooseBrowserStorage, chooseFolder, offlineAudioUrl, storedIds } from "./places";
import { useOffline } from "./store";
import { clearOffline, disableSource, enableSource, loadOffline, placeChanged, syncOffline } from "./sync";

let caches: FakeCaches;
let folders: ReturnType<typeof installFakeFolders>;
let music: FakeFolder;
let streams: string[];

function source(id: number): OfflineSource {
  const track = { id, youtube_id: `vid${id}`, title: `Song ${id}`, status: "ready", has_cover: false };
  return { key: `track:${id}`, type: "track", id, name: `Song ${id}`, tracks: [track] } as unknown as OfflineSource;
}

function answerRequest(input: RequestInfo | URL): Response {
  const url = new URL(String(input), "http://localhost/");
  const stream = /^\/api\/tracks\/(\d+)\/stream/.exec(url.pathname);
  if (stream) {
    streams.push(stream[1]!);
    return new Response(`song ${stream[1]}`, { headers: { "Content-Length": "6" } });
  }
  const ids = url.searchParams.get("ids");
  const items = ids?.split(",").flatMap((id) => source(Number(id)).tracks);
  return new Response(JSON.stringify(ids ? { items } : []), { headers: { "Content-Type": "application/json" } });
}

async function cached(): Promise<string[]> {
  return (await (await caches.open(AUDIO_CACHE)).keys()).map(({ url }) => url.split("/").pop()!);
}

function throughWorker(id: string, range?: string): Promise<Response | undefined> {
  const request = new Request(new URL(offlineAudioUrl(id), "http://localhost/"), { headers: range ? { range } : {} });
  return downloadFolder.cachedResponseWillBeUsed({ request });
}

beforeEach(async () => {
  useLocale.setState({ locale: "en" });
  useConnection.setState({ online: true, offlineMode: false });
  caches = installFakeCaches();
  folders = installFakeFolders();
  music = new FakeFolder("Music");
  folders.pick(music);
  streams = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => answerRequest(input)));
  await loadOffline(1);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  delete window.homejamDesktop;
  useOffline.setState({ userId: null, sources: [], available: new Set(), bytes: {}, status: "idle", folder: null, access: "ok" });
});

describe("a folder for the downloads", () => {
  it("takes over what is there, and gives it back", async () => {
    await enableSource(source(1));
    expect(await cached()).toEqual(["vid1.m4a"]);

    expect(await chooseFolder()).toBe(true);
    await placeChanged();
    expect(music.list("Homejam")).toEqual(["vid1.m4a"]);
    expect(await cached()).toEqual([]);
    expect(useOffline.getState()).toMatchObject({ folder: "Music/Homejam", access: "ok", status: "idle" });

    await enableSource(source(2));
    expect(music.list("Homejam")).toEqual(["vid1.m4a", "vid2.m4a"]);
    await disableSource("track:1");
    expect(music.list("Homejam")).toEqual(["vid2.m4a"]);

    await chooseBrowserStorage();
    await placeChanged();
    expect(await cached()).toEqual(["vid2.m4a"]);
    expect(music.children.size).toBe(0);
    expect(useOffline.getState().folder).toBeNull();
    expect(streams).toEqual(["1", "2"]);
  });

  it("never touches the files of somebody else", async () => {
    const other = await music.getDirectoryHandle("Homejam", { create: true });
    await other.getFileHandle("vid9.m4a", { create: true });
    await chooseFolder();
    await placeChanged();
    await enableSource(source(1));
    const own = await music.getDirectoryHandle("Homejam 2");
    await own.getFileHandle("notes.txt", { create: true });

    await clearOffline();
    expect(music.list("Homejam")).toEqual(["vid9.m4a"]);
    expect(music.list("Homejam 2")).toEqual(["notes.txt"]);
    await chooseBrowserStorage();
    await placeChanged();
    expect(music.list("Homejam 2")).toEqual(["notes.txt"]);
  });

  it("keeps everything playable when the new place is full, and goes on later", async () => {
    await enableSource(source(1));
    music.full = true;
    await chooseFolder();
    await placeChanged();
    expect(useOffline.getState().status).toBe("full");
    expect(await storedIds()).toEqual(new Set(["vid1"]));
    expect(await cached()).toEqual(["vid1.m4a"]);
    expect(music.list("Homejam")).toEqual([]);

    music.full = false;
    await syncOffline();
    expect(music.list("Homejam")).toEqual(["vid1.m4a"]);
    expect(await cached()).toEqual([]);
    expect(streams).toEqual(["1"]);
  });

  it("moves in the offline mode too", async () => {
    await enableSource(source(1));
    useConnection.setState({ online: false, offlineMode: true });
    await chooseFolder();
    await placeChanged();
    expect(music.list("Homejam")).toEqual(["vid1.m4a"]);
  });

  it("waits for a drive that is gone instead of loading everything elsewhere", async () => {
    await chooseFolder();
    await placeChanged();
    await enableSource(source(1));
    music.connected = false;
    await syncOffline();
    expect(useOffline.getState().access).toBe("gone");
    expect(useOffline.getState().available.size).toBe(0);
    await enableSource(source(2));
    await disableSource("track:1");
    expect(streams).toEqual(["1"]);

    music.connected = true;
    await syncOffline();
    expect(useOffline.getState().access).toBe("ok");
    expect(music.list("Homejam")).toEqual(["vid2.m4a"]);
  });

  it("starts anew in the same folder when only its own one was deleted", async () => {
    await chooseFolder();
    await placeChanged();
    await enableSource(source(1));
    const own = await music.getDirectoryHandle("Homejam");
    music.children.clear();
    vi.spyOn(own, "keys").mockImplementation(() => {
      throw new DOMException("deleted", "NotFoundError");
    });
    await chooseFolder();
    await placeChanged();
    expect(music.list("Homejam")).toEqual(["vid1.m4a"]);
    // Picked once more, nothing happens.
    await chooseFolder();
    await placeChanged();
    expect([...music.children.keys()]).toEqual(["Homejam"]);
    expect(streams).toEqual(["1", "1"]);
  });

  it("deletes the songs of another user", async () => {
    await chooseFolder();
    await placeChanged();
    await enableSource(source(1));
    await loadOffline(2);
    expect(music.list("Homejam")).toEqual([]);
    expect(useOffline.getState().folder).toBe("Music/Homejam");
  });
});

describe("the service worker", () => {
  beforeEach(async () => {
    await chooseFolder();
    await placeChanged();
    await enableSource(source(1));
  });

  it("answers with the file, or the part a player asks for", async () => {
    const whole = await throughWorker("vid1");
    expect(whole?.status).toBe(200);
    expect(whole?.headers.get("Content-Length")).toBe("6");

    const cases = [
      ["bytes=0-", "bytes 0-5/6"],
      ["bytes=2-3", "bytes 2-3/6"],
      ["bytes=4-99", "bytes 4-5/6"],
      ["bytes=-2", "bytes 4-5/6"],
    ] as const;
    for (const [range, expected] of cases) {
      const part = await throughWorker("vid1", range);
      expect(part?.status).toBe(206);
      expect(part?.headers.get("Content-Range")).toBe(expected);
    }
    expect((await throughWorker("vid1", "bytes=6-"))?.status).toBe(416);
  });

  it("knows nothing about songs that are not there or not reachable", async () => {
    expect(await throughWorker("vid2")).toBeUndefined();
    music.permission = "prompt";
    expect(await throughWorker("vid1")).toBeUndefined();
  });

  it("prefers the cache", async () => {
    const cachedResponse = new Response("cached");
    const request = new Request("http://localhost/offline/audio/vid1.m4a");
    expect(await downloadFolder.cachedResponseWillBeUsed({ cachedResponse, request })).toBe(cachedResponse);
  });
});

describe("DownloadPlace", () => {
  it("chooses a folder and goes back to the browser", async () => {
    renderWithProviders(<DownloadPlace />);
    expect(screen.getByText("In the browser")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    expect(await screen.findByText("Music/Homejam")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Use the browser" }));
    expect(await screen.findByText("In the browser")).toBeDefined();
  });

  it("says when a folder cannot be used", async () => {
    music.permission = "denied";
    renderWithProviders(<DownloadPlace />);
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    expect(await screen.findByText("This folder cannot be used. Choose another one.")).toBeDefined();
  });

  it("explains why other browsers and old desktop apps cannot do it", () => {
    window.homejamDesktop = {} as DesktopShell;
    renderWithProviders(<DownloadPlace />);
    expect(screen.getByText("In the app")).toBeDefined();
    expect(screen.getByText("Update the desktop app to choose a folder.")).toBeDefined();
    cleanup();
    delete window.homejamDesktop;
    vi.stubGlobal("showDirectoryPicker", undefined);
    renderWithProviders(<DownloadPlace />);
    expect(screen.getByText(/This browser does not let web pages use a folder/)).toBeDefined();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("asks for the folder again after a restart of the browser", async () => {
    await chooseFolder();
    await placeChanged();
    await enableSource(source(1));
    music.permission = "prompt";
    await loadOffline(1);
    expect(useOffline.getState().available.size).toBe(0);

    renderWithProviders(<FolderAccessBanner />);
    fireEvent.click(screen.getByRole("button", { name: "Allow access" }));
    await waitFor(() => expect(useOffline.getState().available).toEqual(new Set(["vid1"])));
    expect(screen.queryByRole("status")).toBeNull();
    expect(streams).toEqual(["1"]);
    await act(async () => {});
  });
});
