import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDeviceVolume } from "../lib/device";
import type { PlayerContext, PlayerState, Track } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import {
  localKey,
  readLocal,
  restorePlayerState,
  toPlayerState,
  updateLocalMeta,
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
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 1, name: "Artist" },
    album: null,
    year: null,
    duration_s: 180,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: false,
    cover_color: null,
    gain_db: null,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    liked: false,
    can_delete: false,
    can_make_private: false,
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
      queued: [],
      index: 1,
      position_ms: 0,
      context: { type: "tracks", id: null },
      shuffle: false,
      smart_shuffle: false,
      repeat: "off",
      volume: 0.8,
    });
  });
});

describe("restorePlayerState", () => {
  function store(overrides: Partial<PlayerState> = {}) {
    writeLocal(7, { state: playerState(overrides), updated_at: "2026-01-03T00:00:00Z" });
  }

  it("restores what was queued, also when a track is in the queue twice", async () => {
    store({ queue: [9, 4, 3, 4], queued: [3], index: 2 });
    mockFetch({ "GET /api/tracks": () => ({ items: [track(3), track(4)], next_cursor: null }) });
    await restorePlayerState(7);
    const state = usePlayer.getState();
    expect(state.queue.map((item) => [item.id, item.queued ?? false])).toEqual([[4, false], [3, false], [4, true]]);
    expect(state.index).toBe(1);
  });

  it("drops missing ids, adjusts the index and restores paused", async () => {
    store();
    mockFetch({ "GET /api/tracks": () => ({ items: [track(3), track(4)], next_cursor: null }) });
    await restorePlayerState(7);
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([3, 4]);
    expect(state.index).toBe(1);
    expect(state.isPlaying).toBe(false);
  });

  it("restores the position, volume and modes", async () => {
    store({ position_ms: 12345, volume: 0.8, repeat: "one", shuffle: true });
    mockFetch({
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

  it("does not overwrite playback that is already running", async () => {
    store();
    mockFetch({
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
    renderWithProviders(<PersistenceHarness userId={7} />);
    usePlayer.getState().playContext([track(3), track(9)], 1, ctx);
    const raw = localStorage.getItem(localKey(7));
    expect(raw).not.toBeNull();
    const stored = JSON.parse(raw as string) as StoredPlayerState;
    expect(stored.state?.queue).toEqual([3, 9]);
    expect(stored.state?.index).toBe(1);
    expect(typeof stored.updated_at).toBe("string");
  });

  it("stores the revision and whether the state changed offline", () => {
    renderWithProviders(<PersistenceHarness userId={7} />);
    usePlayer.getState().playContext([track(3)], 0, ctx);
    updateLocalMeta(7, { revision: 5, changed_offline: true });
    expect(readLocal(7)).toMatchObject({ revision: 5, changed_offline: true });
    updateLocalMeta(7, { revision: null, changed_offline: false });
  });

  it("keeps the volume of the device apart from the session", () => {
    renderWithProviders(<PersistenceHarness userId={7} />);
    usePlayer.getState().setVolume(0.3);
    expect(readDeviceVolume()).toBe(0.3);
    expect(readLocal(7)).toBeNull();
  });

  it("writes the position to localStorage at most every 5 s", () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(Storage.prototype, "setItem");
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

  it("writes the current position to localStorage immediately on pagehide", () => {
    renderWithProviders(<PersistenceHarness userId={7} />);
    usePlayer.getState().playContext([track(1)], 0, ctx); // structural write at position 0
    usePlayer.getState().setPosition(4321); // throttled, not written yet
    expect(readLocal(7)?.state?.position_ms).toBe(0);
    window.dispatchEvent(new Event("pagehide"));
    expect(readLocal(7)?.state?.position_ms).toBe(4321);
  });

  it("writes the current position to localStorage when the page becomes hidden", () => {
    vi.spyOn(Document.prototype, "visibilityState", "get").mockReturnValue("hidden");
    renderWithProviders(<PersistenceHarness userId={7} />);
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.getState().setPosition(4321);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(readLocal(7)?.state?.position_ms).toBe(4321);
  });

  it("restores paused at the exact flushed position after a reload", async () => {
    mockFetch({ "GET /api/tracks": () => ({ items: [track(3), track(9)], next_cursor: null }) });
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