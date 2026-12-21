import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerContext, PlayerState, Track } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import {
  chooseNewer,
  localKey,
  readLocal,
  restorePlayerState,
  toPlayerState,
  usePlayerPersistence,
  writeLocal,
  type StoredPlayerState,
} from "./persistence";
import { resetPlayer, usePlayer } from "./store";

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

function playerState(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    queue: [3, 9, 4],
    original_queue: null,
    index: 2,
    position_ms: 0,
    context: { type: "tracks", id: null },
    shuffle: false,
    repeat: "off",
    volume: 1,
    ...overrides,
  };
}

function PersistenceHarness({ userId }: { userId: number | null }) {
  usePlayerPersistence(userId);
  return null;
}

beforeEach(() => {
  resetPlayer();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetPlayer();
  localStorage.clear();
});

describe("toPlayerState", () => {
  it("serializes the store with track ids", () => {
    usePlayer.getState().playContext([track(3), track(9), track(4)], 1, ctx);
    usePlayer.getState().setVolume(0.8);
    const state = toPlayerState(usePlayer.getState());
    expect(state).toEqual({
      queue: [3, 9, 4],
      original_queue: null,
      index: 1,
      position_ms: 0,
      context: { type: "tracks", id: null },
      shuffle: false,
      repeat: "off",
      volume: 0.8,
    });
  });
});

describe("chooseNewer", () => {
  it("picks the newer updated_at", () => {
    const older: StoredPlayerState = { state: playerState({ position_ms: 111 }), updated_at: "2026-01-01T00:00:00Z" };
    const newer: StoredPlayerState = { state: playerState({ position_ms: 222 }), updated_at: "2026-01-02T00:00:00Z" };
    expect(chooseNewer(newer, older)).toBe(newer);
    expect(chooseNewer(older, newer)).toBe(newer);
  });

  it("handles either side being null", () => {
    const stored: StoredPlayerState = { state: playerState(), updated_at: "2026-01-01T00:00:00Z" };
    expect(chooseNewer(null, null)).toBeNull();
    expect(chooseNewer(stored, null)).toBe(stored);
    expect(chooseNewer(null, stored)).toBe(stored);
    expect(chooseNewer({ state: playerState(), updated_at: null }, stored)).toBe(stored);
    expect(chooseNewer(stored, { state: playerState(), updated_at: null })).toBe(stored);
  });
});

describe("restorePlayerState", () => {
  it("drops missing ids, adjusts the index and restores paused", async () => {
    mockFetch({
      "GET /api/player-state": () => ({ state: playerState(), updated_at: "2026-01-02T00:00:00Z" }),
      "GET /api/tracks": () => ({ items: [track(3), track(4)], next_cursor: null }),
    });
    await restorePlayerState(7);
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([3, 4]);
    expect(state.index).toBe(1);
    expect(state.isPlaying).toBe(false);
  });

  it("restores the position, volume and modes", async () => {
    mockFetch({
      "GET /api/player-state": () => ({
        state: playerState({ position_ms: 12345, volume: 0.8, repeat: "one", shuffle: true }),
        updated_at: "2026-01-02T00:00:00Z",
      }),
      "GET /api/tracks": () => ({ items: [track(3), track(9), track(4)], next_cursor: null }),
    });
    await restorePlayerState(7);
    const state = usePlayer.getState();
    expect(state.positionMs).toBe(12345);
    expect(state.volume).toBe(0.8);
    expect(state.repeat).toBe("one");
    expect(state.shuffle).toBe(true);
    expect(state.isPlaying).toBe(false);
  });

  it("prefers the newer of local and server", async () => {
    writeLocal(7, {
      state: playerState({ position_ms: 111 }),
      updated_at: "2026-01-03T00:00:00Z",
    });
    mockFetch({
      "GET /api/player-state": () => ({
        state: playerState({ position_ms: 222 }),
        updated_at: "2026-01-02T00:00:00Z",
      }),
      "GET /api/tracks": () => ({ items: [track(3), track(9), track(4)], next_cursor: null }),
    });
    await restorePlayerState(7);
    expect(usePlayer.getState().positionMs).toBe(111);
  });

  it("falls back to the local copy when the server is unreachable", async () => {
    writeLocal(7, {
      state: playerState({ position_ms: 111 }),
      updated_at: "2026-01-03T00:00:00Z",
    });
    mockFetch({
      "GET /api/player-state": () => new Response(null, { status: 500 }),
      "GET /api/tracks": () => ({ items: [track(3), track(9), track(4)], next_cursor: null }),
    });
    await restorePlayerState(7);
    expect(usePlayer.getState().positionMs).toBe(111);
  });

  it("does not overwrite playback that is already running", async () => {
    mockFetch({
      "GET /api/player-state": () => ({ state: playerState(), updated_at: "2026-01-02T00:00:00Z" }),
      "GET /api/tracks": () => ({ items: [track(3), track(9), track(4)], next_cursor: null }),
    });
    usePlayer.getState().playContext([track(5)], 0, ctx);
    await restorePlayerState(7);
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([5]);
    expect(usePlayer.getState().isPlaying).toBe(true);
  });
});

describe("usePlayerPersistence", () => {
  it("writes the local copy on every relevant change", () => {
    mockFetch({ "GET /api/player-state": () => ({ state: null, updated_at: null }) });
    renderWithProviders(<PersistenceHarness userId={7} />);
    usePlayer.getState().playContext([track(3), track(9)], 1, ctx);
    const raw = localStorage.getItem(localKey(7));
    expect(raw).not.toBeNull();
    const stored = JSON.parse(raw as string) as StoredPlayerState;
    expect(stored.state?.queue).toEqual([3, 9]);
    expect(stored.state?.index).toBe(1);
    expect(typeof stored.updated_at).toBe("string");
  });

  it("writes the position to localStorage at most every 5 s", () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(Storage.prototype, "setItem");
    mockFetch({ "GET /api/player-state": () => ({ state: null, updated_at: null }) });
    renderWithProviders(<PersistenceHarness userId={7} />);
    usePlayer.getState().playContext([track(1)], 0, ctx); // structural write
    spy.mockClear();
    usePlayer.getState().setPosition(1000);
    usePlayer.getState().setPosition(2000);
    expect(spy).toHaveBeenCalledTimes(0); // within 5 s of the structural write
    vi.advanceTimersByTime(5000);
    usePlayer.getState().setPosition(7000);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("pushes every 15 s while playing and on pause", async () => {
    vi.useFakeTimers();
    const pushes: Array<{ state: PlayerState; updated_at: string }> = [];
    mockFetch({
      "GET /api/player-state": () => ({ state: null, updated_at: null }),
      "PUT /api/player-state": (init) => {
        pushes.push(JSON.parse(String(init?.body)));
        return { state: null, updated_at: null };
      },
    });
    renderWithProviders(<PersistenceHarness userId={7} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    usePlayer.getState().playContext([track(1)], 0, ctx);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(pushes).toHaveLength(1); // track change: debounced push
    expect(pushes[0]?.state.queue).toEqual([1]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(pushes).toHaveLength(2); // 15 s interval while playing
    usePlayer.getState().pause();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(pushes).toHaveLength(3); // pause: debounced push
  });

  it("writes the current position to localStorage immediately on pagehide", () => {
    mockFetch({ "GET /api/player-state": () => ({ state: null, updated_at: null }) });
    renderWithProviders(<PersistenceHarness userId={7} />);
    usePlayer.getState().playContext([track(1)], 0, ctx); // structural write at position 0
    usePlayer.getState().setPosition(4321); // throttled, not written yet
    expect(readLocal(7)?.state?.position_ms).toBe(0);
    window.dispatchEvent(new Event("pagehide"));
    expect(readLocal(7)?.state?.position_ms).toBe(4321);
  });

  it("writes the current position to localStorage when the page becomes hidden", () => {
    vi.spyOn(Document.prototype, "visibilityState", "get").mockReturnValue("hidden");
    mockFetch({ "GET /api/player-state": () => ({ state: null, updated_at: null }) });
    renderWithProviders(<PersistenceHarness userId={7} />);
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.getState().setPosition(4321);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(readLocal(7)?.state?.position_ms).toBe(4321);
  });

  it("restores paused at the exact flushed position after a reload", async () => {
    mockFetch({
      "GET /api/player-state": () => ({ state: null, updated_at: null }),
      "GET /api/tracks": () => ({ items: [track(3), track(9)], next_cursor: null }),
    });
    renderWithProviders(<PersistenceHarness userId={7} />);
    usePlayer.getState().playContext([track(3), track(9)], 1, ctx);
    usePlayer.getState().setPosition(4321);
    window.dispatchEvent(new Event("pagehide"));
    cleanup(); // leave the app before simulating the reload
    resetPlayer();
    await restorePlayerState(7);
    expect(usePlayer.getState().positionMs).toBe(4321);
    expect(usePlayer.getState().isPlaying).toBe(false); // playback never starts automatically
  });

  it("does not push while nothing plays", async () => {
    vi.useFakeTimers();
    const puts: unknown[] = [];
    mockFetch({
      "GET /api/player-state": () => ({ state: null, updated_at: null }),
      "PUT /api/player-state": (init) => {
        puts.push(init?.body);
        return { state: null, updated_at: null };
      },
    });
    renderWithProviders(<PersistenceHarness userId={7} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(puts).toHaveLength(0);
  });
});

describe("local storage", () => {
  it("reads back what was written and tolerates corrupt data", () => {
    const envelope: StoredPlayerState = {
      state: playerState({ position_ms: 42 }),
      updated_at: "2026-01-02T00:00:00Z",
    };
    writeLocal(7, envelope);
    expect(readLocal(7)).toEqual(envelope);
    localStorage.setItem(localKey(8), "not json");
    expect(readLocal(8)).toBeNull();
    localStorage.setItem(localKey(9), JSON.stringify({ state: null, updated_at: null }));
    expect(readLocal(9)).toBeNull();
  });
});