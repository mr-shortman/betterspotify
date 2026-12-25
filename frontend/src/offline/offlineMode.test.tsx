import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useRoutes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pwaCaching } from "../../pwaCaching";
import { useLocale } from "../i18n";
import { checkConnection, useConnection } from "../lib/connection";
import type { Me } from "../lib/types";
import { AudioEngine } from "../player/engine";
import { PlayerSync, playerSync } from "../player/session";
import { resetPlayer, usePlayer } from "../player/store";
import { routes } from "../routes";
import { installFakeCaches, type FakeCaches } from "../test/fakeCaches";
import { clientTarget, FakePlayerServer, fakeTrack } from "../test/fakePlayerServer";
import { renderWithProviders } from "../test/render";
import { TrackMenu } from "../tracks/TrackMenu";
import { trackSource } from "./files";
import { MODE_CACHE, switchOfflineMode } from "./mode";
import { useOffline } from "./store";

const ctx = { type: "tracks", id: null } as const;
const tracks = [1, 2, 3, 4].map((id) => fakeTrack(id));
const file = (id: number) => `/offline/audio/${fakeTrack(id).youtube_id}.m4a`;
const player = () => usePlayer.getState();

function download(...ids: number[]): void {
  useOffline.setState({
    userId: 1,
    sources: ids.map((id) => trackSource(fakeTrack(id))),
    available: new Set(ids.map((id) => fakeTrack(id).youtube_id)),
  });
}

class FakeAudio extends EventTarget {
  src = "";
  currentTime = 0;
  duration = Number.NaN;
  volume = 1;
  preload = "";
  paused = true;
  ended = false;
  readyState = 4;
  loaded: string[] = [];
  play(): Promise<void> {
    this.paused = false;
    this.loaded.push(this.src);
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  removeAttribute(): void {
    this.src = "";
  }
  load(): void {}
}

let fake: FakeCaches;

beforeEach(() => {
  localStorage.clear();
  resetPlayer();
  useLocale.setState({ locale: "en" });
  useConnection.setState({ online: true, offlineMode: false });
  fake = installFakeCaches();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  resetPlayer();
  localStorage.clear();
  useConnection.setState({ online: true, offlineMode: false });
  useOffline.setState({ userId: null, sources: [], available: new Set(), bytes: {}, status: "idle" });
});

describe("the switch", () => {
  it("is remembered, stops the probe and tells the service worker", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await switchOfflineMode(true);
    expect(localStorage.getItem("bs.offline-mode")).toBe("1");
    expect(await fake.has(MODE_CACHE)).toBe(true);
    expect(await checkConnection()).toBe(false);
    expect(useConnection.getState()).toMatchObject({ online: false, offlineMode: true });
    expect(fetchMock).not.toHaveBeenCalled();

    await switchOfflineMode(false);
    await waitFor(() => expect(useConnection.getState()).toMatchObject({ online: true, offlineMode: false }));
    expect(localStorage.getItem("bs.offline-mode")).toBeNull();
    expect(await fake.has(MODE_CACHE)).toBe(false);
  });

  it("counts from the first moment after a start", async () => {
    localStorage.setItem("bs.offline-mode", "1");
    vi.resetModules();
    const again = await import("../lib/connection");
    expect(again.useConnection.getState()).toEqual({ online: false, offlineMode: true });
  });
});

describe("the service worker", () => {
  it("fetches nothing while the mode is on, neither covers nor answers", async () => {
    type Plugin = { requestWillFetch?: (options: { request: Request }) => Promise<Request> };
    const request = new Request("https://app.example/api/covers/x");
    for (const rule of pwaCaching.filter(({ handler }) => handler !== "CacheOnly")) {
      const [plugin] = (rule.options as { plugins: Plugin[] }).plugins;
      expect(await plugin?.requestWillFetch?.({ request })).toBe(request);
      await fake.open(MODE_CACHE);
      await expect(plugin?.requestWillFetch?.({ request })).rejects.toThrow();
      await fake.delete(MODE_CACHE);
    }
  });

  it("gets functions that need nothing from outside", () => {
    for (const { options } of pwaCaching) {
      for (const plugin of (options as { plugins?: Record<string, unknown>[] }).plugins ?? []) {
        for (const part of Object.values(plugin)) expect(String(part)).not.toMatch(/MODE_CACHE|__vite|import/);
      }
    }
  });
});

describe("the player in the offline mode", () => {
  function setup() {
    const audios: FakeAudio[] = [];
    const engine = new AudioEngine(
      () => {
        const audio = new FakeAudio();
        audios.push(audio);
        return audio as unknown as HTMLAudioElement;
      },
      { singleElement: false },
    );
    engine.start();
    return { audios, engine };
  }

  it("cuts a stream off and goes on with the next downloaded song", async () => {
    download(3);
    const { audios, engine } = setup();
    player().playContext(tracks, 0, ctx);
    expect(audios[0]?.src).toContain("/api/tracks/1/stream");
    act(() => useConnection.setState({ online: false, offlineMode: true }));
    expect(player()).toMatchObject({ index: 2, isPlaying: true });
    expect(audios[0]?.src).toBe(file(3));
    expect(audios[0]?.paused).toBe(false);
    engine.stop();
  });

  it("goes on from the file at the same place when the song is here", () => {
    const { audios, engine } = setup();
    player().playContext(tracks, 0, ctx);
    player().setPosition(42000);
    download(1);
    useConnection.setState({ online: false, offlineMode: true });
    expect(audios[0]?.src).toBe(file(1));
    audios[0]?.dispatchEvent(new Event("loadedmetadata"));
    expect(audios[0]?.currentTime).toBe(42);
    engine.stop();
  });

  it("stops when nothing is here, and plays again when the mode is off", () => {
    const { audios, engine } = setup();
    player().playContext(tracks, 0, ctx);
    useConnection.setState({ online: false, offlineMode: true });
    expect(player().isPlaying).toBe(false);
    expect(player().notice?.code).toBe("not_downloaded");
    expect(audios[0]?.src).toBe("");
    player().play();
    expect(player().isPlaying).toBe(false);

    useConnection.setState({ online: true, offlineMode: false });
    player().play();
    expect(audios[0]?.src).toContain("/api/tracks/1/stream");
    expect(player().isPlaying).toBe(true);
    engine.stop();
  });

  it("never streams a song whose file turned out to be gone", () => {
    download(1, 2);
    useConnection.setState({ online: false, offlineMode: true });
    const { audios, engine } = setup();
    player().playContext(tracks, 0, ctx);
    audios[0]?.dispatchEvent(new Event("error"));
    expect(player().index).toBe(1);
    expect(audios[0]?.src).toBe(file(2));
    expect(audios.flatMap((audio) => audio.loaded).every((src) => src.startsWith("/offline/"))).toBe(true);
    engine.stop();
  });

  it("goes back only to songs that are here", () => {
    download(1, 3);
    player().playContext(tracks, 2, ctx);
    useConnection.setState({ online: false, offlineMode: true });
    player().previous();
    expect(player().index).toBe(0);
    player().previous();
    expect(player().index).toBe(0);
  });
});

describe("the session around the offline mode", () => {
  let server: FakePlayerServer;
  let sync: PlayerSync;

  async function settle(): Promise<void> {
    for (let step = 0; step < 100; step += 1) await Promise.resolve();
  }

  beforeEach(async () => {
    server = new FakePlayerServer();
    server.install();
    sync = new PlayerSync("me");
    sync.start(1);
    await settle();
    download(1, 2, 3, 4);
  });

  afterEach(() => sync.stop());

  it("gives the device up and brings back what was heard meanwhile", async () => {
    player().playContext(tracks, 0, ctx);
    await settle();
    await sync.part();
    useConnection.setState({ online: false, offlineMode: true });
    expect(server.session).toMatchObject({ active: null, is_playing: false });
    expect(player().isPlaying).toBe(true);

    const before = server.requests.length;
    player().next();
    player().next();
    player().pause();
    await settle();
    expect(server.requests).toHaveLength(before);

    useConnection.setState({ online: true, offlineMode: false });
    await settle();
    expect(server.session).toMatchObject({ index: 2, is_playing: false });
    expect(player().index).toBe(2);
  });

  it("takes what another device did meanwhile when nothing plays here", async () => {
    player().playContext(tracks, 0, ctx);
    await settle();
    await sync.part();
    useConnection.setState({ online: false, offlineMode: true });
    player().pause();
    server.change({ index: 3, is_playing: true }, clientTarget("other"));
    useConnection.setState({ online: true, offlineMode: false });
    await settle();
    expect(player()).toMatchObject({ index: 3, role: "remote" });
  });

  it("ignores what the server says between the goodbye and the switch", async () => {
    player().playContext(tracks, 0, ctx);
    await settle();
    await sync.part();
    sync.receive({ ...server.session });
    await settle();
    expect(player().isPlaying).toBe(true);
    expect(server.sent("POST /api/player/claim")).toHaveLength(0);
  });
});

describe("the app in the offline mode", () => {
  const me: Me = {
    id: 1,
    username: "ada",
    role: "user",
    created_at: "2026-01-01T00:00:00Z",
    locale: null,
    theme: "dark",
    color: "cover",
    normalize_volume: true,
    crossfade_s: 0,
    import_private: false,
    analyze_private: false,
    show_radios: true,
    smart_shuffle_every: 3,
  };

  function App() {
    return useRoutes(routes);
  }

  async function open(route: string) {
    const events = vi.fn();
    class FakeEventSource extends EventTarget {
      constructor(url: string) {
        super();
        events(url);
      }
      close(): void {}
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    const fetchMock = vi.fn(async () => Promise.reject(new TypeError("network")));
    vi.stubGlobal("fetch", fetchMock);
    const cache = await fake.open("bs-api");
    await cache.put("/api/auth/me", new Response(JSON.stringify(me)));
    await cache.put("/api/auth/status", new Response(JSON.stringify({ setup_required: false })));
    const audio = await fake.open("bs-offline-audio");
    await audio.put(file(1), new Response("x"));
    const state = { version: 1, user_id: 1, sources: [trackSource(fakeTrack(1))], bytes: {} };
    await (await fake.open("bs-offline-meta")).put("/offline/state.json", new Response(JSON.stringify(state)));
    useConnection.setState({ online: false, offlineMode: true });
    renderWithProviders(<App />, { route });
    return { events, fetchMock };
  }

  afterEach(() => playerSync.stop());

  it("starts, shows the downloads and never uses the network", async () => {
    const { events, fetchMock } = await open("/library/tracks");
    expect(await screen.findByText(fakeTrack(1).title)).toBeTruthy();
    expect(screen.getByText("Offline mode is on.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "On this device" }).getAttribute("aria-pressed")).toBe("true");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("pagehide"));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
  });

  it("is switched off in the banner and on in the settings", async () => {
    await open("/settings/offline");
    const toggle = await screen.findByRole<HTMLInputElement>("checkbox", { name: "Offline mode" });
    expect(toggle.checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Switch off" }));
    await waitFor(() => expect(toggle.checked).toBe(false));
    await waitFor(() => expect(toggle.disabled).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(useConnection.getState().offlineMode).toBe(true));
    // Switched off in another tab.
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: "bs.offline-mode", newValue: null })));
    await waitFor(() => expect(useConnection.getState().offlineMode).toBe(false));
  });
});

describe("downloading a single song", () => {
  it("works in its menu and is taken back there", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        if (path.startsWith("/api/tracks?ids=")) return new Response(JSON.stringify({ items: [fakeTrack(1)] }));
        if (path.includes("/stream")) return new Response("sound", { headers: { "Content-Length": "5" } });
        return new Response("[]");
      }),
    );
    useOffline.setState({ userId: 1 });
    renderWithProviders(<TrackMenu track={fakeTrack(1)} />);
    fireEvent.click(screen.getByRole("button", { name: "Track options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Download" }));
    await waitFor(() => expect(useOffline.getState().available.has(fakeTrack(1).youtube_id)).toBe(true));
    await waitFor(() => expect(useOffline.getState().status).toBe("idle"));

    fireEvent.click(screen.getByRole("button", { name: "Track options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove download" }));
    await waitFor(() => expect(useOffline.getState().available.size).toBe(0));
  });
});
