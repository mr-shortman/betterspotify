import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { checkConnection, useConnection } from "../lib/connection";
import type { PlayerContext, Track } from "../lib/types";
import { AudioEngine } from "../player/engine";
import { resetPlayer, usePlayer } from "../player/store";
import { writeLocal } from "../player/persistence";
import { restorePlayerState } from "../player/persistence";
import { mockFetch, renderWithProviders } from "../test/render";
import { TrackTable } from "../tracks/TrackTable";
import { useNormalization } from "../player/normalization";
import { isPlayable, nextPlayable, offlineTracks, sourceUrl, usePlayable } from "./playable";
import { useOffline } from "./store";

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    title: `Song ${id}`,
    artist: { id: 1, name: "Artist" },
    album: null,
    year: null,
    duration_s: 180,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: false,
    gain_db: null,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    liked: false,
    can_delete: false,
    ...overrides,
  };
}

const ctx: PlayerContext = { type: "tracks", id: null };

class FakeAudio {
  private source = "";
  srcHistory: string[] = [];
  currentTime = 0;
  duration = Number.NaN;
  volume = 1;
  preload = "";
  paused = true;
  ended = false;
  playCalls = 0;
  pauseCalls = 0;
  playResult: () => Promise<void> = () => Promise.resolve();
  readyState = 4;
  listeners = new Map<string, Set<EventListener>>();

  get src(): string {
    return this.source;
  }

  set src(value: string) {
    this.source = value;
    this.srcHistory.push(value);
  }

  play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
    return this.playResult();
  }

  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
  }

  addEventListener(type: string, listener: EventListener): void {
    const list = this.listeners.get(type) ?? new Set<EventListener>();
    list.add(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string): void {
    const event = new Event(type);
    Object.defineProperty(event, "currentTarget", { value: this, configurable: true });
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener.call(this, event);
    }
  }
}

function setupEngine(options?: { singleElement: boolean }) {
  const audios: FakeAudio[] = [];
  const engine = new AudioEngine(
    () => {
      const audio = new FakeAudio();
      audios.push(audio);
      return audio as unknown as HTMLAudioElement;
    },
    options,
  );
  engine.start();
  return { audios, engine };
}

function setOnline(online: boolean): void {
  useConnection.setState({ online });
}

function setAvailable(...ids: string[]): void {
  useOffline.setState({ available: new Set(ids) });
}

beforeEach(() => {
  resetPlayer();
  useNormalization.getState().setEnabled(false);
  useConnection.setState({ online: true });
  useOffline.setState({
    userId: null,
    sources: [],
    available: new Set<string>(),
    bytes: {},
    status: "idle",
  });
  useLocale.setState({ locale: "en" });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetPlayer();
  localStorage.clear();
});

describe("playable helpers", () => {
  it("uses the offline URL when available and the stream URL otherwise, also online", () => {
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    setAvailable("A");
    expect(sourceUrl(a)).toBe("/offline/audio/A.m4a");
    expect(sourceUrl(b)).toBe("/api/tracks/2/stream?v=B");

    setOnline(false);
    expect(isPlayable(a)).toBe(true);
    expect(isPlayable(b)).toBe(false);
    expect(isPlayable(track(3, { status: "pending" }))).toBe(false);
    expect(sourceUrl(a)).toBe("/offline/audio/A.m4a");
  });

  it("returns available tracks from stored sources in the order of ids", () => {
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const c = track(3, { youtube_id: "C" });
    useOffline.setState({
      sources: [
        { key: "liked", type: "liked", id: null, name: "", tracks: [a, b, c] },
      ],
      available: new Set(["A", "C"]),
    });
    expect(offlineTracks([3, 2, 1]).map((item) => item.id)).toEqual([3, 1]);
    expect(offlineTracks([2])).toEqual([]);
  });

  it("skips unavailable tracks offline and falls back to nextIndex", () => {
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const c = track(3, { youtube_id: "C" });
    setAvailable("A", "C");
    setOnline(false);
    expect(nextPlayable({ queue: [a, b, c], index: 0, repeat: "off" })).toBe(2);
    setAvailable("A");
    expect(nextPlayable({ queue: [a, b, c], index: 0, repeat: "off" })).toBe(1);
    expect(nextPlayable({ queue: [a, b, c], index: 0, repeat: "all" })).toBe(0);
    expect(nextPlayable({ queue: [a, b, c], index: 2, repeat: "off" })).toBeNull();
  });

  it("exposes playability as a hook", () => {
    const a = track(1, { youtube_id: "A" });
    setOnline(false);
    setAvailable("A");
    function Probe() {
      return <span>{usePlayable(a) ? "yes" : "no"}</span>;
    }
    renderWithProviders(<Probe />);
    expect(screen.getByText("yes")).toBeTruthy();
    cleanup();
    const b = track(2, { youtube_id: "B" });
    function Other() {
      return <span>{usePlayable(b) ? "yes" : "no"}</span>;
    }
    renderWithProviders(<Other />);
    expect(screen.getByText("no")).toBeTruthy();
  });
});

describe("offline engine playback", () => {
  it("does not assign a new src when the playing track becomes available", () => {
    const { audios, engine } = setupEngine();
    const current = audios[0]!;
    usePlayer.getState().playContext([track(1, { youtube_id: "A" }), track(2, { youtube_id: "B" })], 0, ctx);
    current.srcHistory.length = 0;
    setAvailable("A");
    usePlayer.getState().setVolume(0.4);
    expect(current.srcHistory).toHaveLength(0);
    expect(current.src).toBe("/api/tracks/1/stream?v=A");
    engine.stop();
  });

  it("removes a missing offline file and continues from the network at the same position", () => {
    mockFetch({ "GET /api/health": () => ({ status: "ok" }) });
    const { audios, engine } = setupEngine();
    const current = audios[0]!;
    setAvailable("A");
    usePlayer.getState().playContext([track(1, { youtube_id: "A" })], 0, ctx);
    expect(current.src).toBe("/offline/audio/A.m4a");
    expect(current.srcHistory).toHaveLength(1);
    usePlayer.setState({ positionMs: 30000 });

    current.dispatch("error");
    expect(useOffline.getState().available.has("A")).toBe(false);
    expect(current.src).toBe("/api/tracks/1/stream?v=A");
    expect(usePlayer.getState().isPlaying).toBe(true);
    expect(usePlayer.getState().waitingForNetwork).toBe(false);
    expect((engine as unknown as { errorCount: number }).errorCount).toBe(0);

    current.currentTime = 0;
    current.dispatch("loadedmetadata");
    expect(current.currentTime).toBe(30);
    expect(current.paused).toBe(false);
    engine.stop();
  });

  it("skips to the next available track on ended while offline", () => {
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const c = track(3, { youtube_id: "C" });
    const { audios, engine } = setupEngine();
    const current = audios[0]!;
    usePlayer.getState().playContext([a, b, c], 0, ctx);
    setAvailable("A", "C");
    setOnline(false);
    current.dispatch("ended");
    expect(usePlayer.getState().index).toBe(2);
    expect(current.src).toBe("/offline/audio/C.m4a");
    engine.stop();
  });

  it("waits after a network error when no downloaded track follows", async () => {
    let online = false;
    mockFetch({
      "GET /api/health": () => new Response(null, { status: online ? 200 : 502 }),
    });
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const c = track(3, { youtube_id: "C" });
    const { audios, engine } = setupEngine();
    const current = audios[0]!;
    usePlayer.getState().playContext([a, b, c], 0, ctx);
    setAvailable("A");
    setOnline(false);
    current.dispatch("ended");
    expect(usePlayer.getState().index).toBe(1);
    expect(current.src).toBe("/api/tracks/2/stream?v=B");

    current.dispatch("error");
    await waitFor(() => expect(usePlayer.getState().waitingForNetwork).toBe(true));
    expect(usePlayer.getState().index).toBe(1);
    expect(usePlayer.getState().isPlaying).toBe(true);

    online = true;
    await checkConnection();
    expect(current.src).toBe("/api/tracks/2/stream?v=B");
    engine.stop();
  });

  it("repeats the current available track with repeat all offline", () => {
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const c = track(3, { youtube_id: "C" });
    const { audios, engine } = setupEngine();
    const current = audios[0]!;
    setAvailable("A");
    usePlayer.getState().playContext([a, b, c], 0, ctx);
    setOnline(false);
    usePlayer.setState({ repeat: "all" });
    current.dispatch("ended");
    expect(usePlayer.getState().index).toBe(0);
    expect(current.src).toBe("/offline/audio/A.m4a");
    engine.stop();
  });

  it("skips unavailable tracks on next while offline and preloads only playable ones", () => {
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const c = track(3, { youtube_id: "C" });
    const { audios, engine } = setupEngine();
    const [current, preload] = audios;
    setAvailable("A", "C");
    usePlayer.getState().playContext([a, b, c], 0, ctx);
    setOnline(false);
    current!.duration = 100;
    current!.currentTime = 80;
    current!.dispatch("timeupdate");
    expect(preload!.src).toBe("/offline/audio/C.m4a");

    usePlayer.getState().next();
    expect(usePlayer.getState().index).toBe(2);
    expect(preload!.src).toBe("/offline/audio/C.m4a");
    engine.stop();
  });
});

describe("offline store playContext", () => {
  it("queues only playable tracks offline and keeps the old queue when none is playable", () => {
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const c = track(3, { youtube_id: "C" });
    const d = track(4, { youtube_id: "D" });
    setAvailable("A", "C");
    setOnline(false);
    usePlayer.getState().playContext([a, b, c], 1, ctx);
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 3]);
    expect(usePlayer.getState().isPlaying).toBe(true);

    const before = usePlayer.getState();
    usePlayer.getState().playContext([b, d], 0, { type: "playlist", id: 9 });
    const after = usePlayer.getState();
    expect(after.queue).toBe(before.queue);
    expect(after.index).toBe(before.index);
    expect(after.context).toBe(before.context);
    expect(after.isPlaying).toBe(before.isPlaying);
  });
});

describe("restorePlayerState offline", () => {
  it("restores available queue tracks from the local state when the tracks request fails", async () => {
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    useOffline.setState({
      sources: [{ key: "liked", type: "liked", id: null, name: "", tracks: [a, b] }],
      available: new Set(["B"]),
    });
    writeLocal(7, {
      state: {
        queue: [a.id, b.id],
        original_queue: null,
        index: 0,
        position_ms: 42000,
        context: { type: "tracks", id: null },
        shuffle: false,
        repeat: "off",
        volume: 1,
      },
      updated_at: "2026-01-03T00:00:00Z",
    });
    mockFetch({
      "GET /api/player-state": () => ({ state: null, updated_at: null }),
      "GET /api/tracks": () => new Response(null, { status: 500 }),
    });

    await restorePlayerState(7);
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([b.id]);
    expect(state.index).toBe(0);
    expect(state.isPlaying).toBe(false);
    expect(state.positionMs).toBe(42000);
  });

  it("restores nothing when no queued track is downloaded", async () => {
    const a = track(1, { youtube_id: "A" });
    useOffline.setState({
      sources: [{ key: "liked", type: "liked", id: null, name: "", tracks: [a] }],
      available: new Set(),
    });
    writeLocal(7, {
      state: {
        queue: [a.id],
        original_queue: null,
        index: 0,
        position_ms: 0,
        context: { type: "tracks", id: null },
        shuffle: false,
        repeat: "off",
        volume: 1,
      },
      updated_at: "2026-01-03T00:00:00Z",
    });
    mockFetch({
      "GET /api/player-state": () => ({ state: null, updated_at: null }),
      "GET /api/tracks": () => new Response(null, { status: 500 }),
    });

    await restorePlayerState(7);
    expect(usePlayer.getState().queue).toEqual([]);
  });
});

describe("TrackTable offline", () => {
  it("greys out and blocks non-downloaded rows offline on tap, Enter and double click", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: query === "(hover: none)",
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    setOnline(false);
    const onPlay = vi.fn();
    const notDownloaded = track(1, { youtube_id: "A", title: "Not Downloaded" });
    renderWithProviders(<TrackTable tracks={[notDownloaded]} onPlay={onPlay} />);
    const row = screen.getByText("Not Downloaded").closest("tr")!;
    expect(row.className).toContain("opacity-50");
    expect(screen.queryByRole("button", { name: "Play" })).toBeNull();

    fireEvent.click(row);
    fireEvent.doubleClick(row);
    fireEvent.keyDown(row, { key: "Enter" });
    expect(onPlay).not.toHaveBeenCalled();
  });

  it("shows the downloaded label in English and German", () => {
    const downloaded = track(1, { youtube_id: "A", title: "Downloaded Song" });
    setOnline(false);
    setAvailable("A");
    const onPlay = vi.fn();
    renderWithProviders(<TrackTable tracks={[downloaded]} onPlay={onPlay} />);
    expect(screen.getByRole("img", { name: "Downloaded" })).toBeTruthy();
    const row = screen.getByText("Downloaded Song").closest("tr")!;
    expect(row.className).not.toContain("opacity-50");
    fireEvent.doubleClick(row);
    expect(onPlay).toHaveBeenCalledWith(downloaded, 0);

    cleanup();
    useLocale.setState({ locale: "de" });
    renderWithProviders(<TrackTable tracks={[downloaded]} onPlay={vi.fn()} />);
    expect(screen.getByRole("img", { name: "Heruntergeladen" })).toBeTruthy();
  });
});
