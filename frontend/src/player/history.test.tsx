import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerContext, Track } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { PlayTracker, usePlayHistory, type Play } from "./history";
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

/** Advance the tracker in small real-playback steps; returns the last play it returned. */
function advance(tracker: PlayTracker, from: number, to: number, step = 1000): Play | null {
  let result: Play | null = null;
  for (let ms = from + step; ms <= to; ms += step) {
    const play = tracker.onTime(ms);
    if (play !== null) result = play;
  }
  return result;
}

function HistoryHarness() {
  usePlayHistory(1);
  return null;
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  resetPlayer();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetPlayer();
});

describe("PlayTracker", () => {
  it("posts a 200 s track after 30 s of playing, not before", () => {
    const tracker = new PlayTracker();
    tracker.onTrackStart(1, 200000);
    expect(advance(tracker, 0, 29000)).toBeNull();
    expect(advance(tracker, 29000, 30000)).toEqual({ track_id: 1, played_ms: 30000 });
  });

  it("posts a 40 s track at 20 s (50 %)", () => {
    const tracker = new PlayTracker();
    tracker.onTrackStart(2, 40000);
    expect(advance(tracker, 0, 19000)).toBeNull();
    expect(advance(tracker, 19000, 20000)).toEqual({ track_id: 2, played_ms: 20000 });
  });

  it("counts a seek jump of 60 s as nothing", () => {
    const tracker = new PlayTracker();
    tracker.onTrackStart(3, 200000);
    expect(advance(tracker, 0, 5000)).toBeNull(); // 5 s of playing
    expect(tracker.onTime(65000)).toBeNull(); // 60 s jump is not listened time
    expect(advance(tracker, 65000, 89000)).toBeNull(); // 24 s more: 29 s total
    expect(advance(tracker, 89000, 90000)).toEqual({ track_id: 3, played_ms: 30000 });
  });

  it("posts only once per play", () => {
    const tracker = new PlayTracker();
    tracker.onTrackStart(4, 200000);
    expect(advance(tracker, 0, 30000)).toEqual({ track_id: 4, played_ms: 30000 });
    expect(advance(tracker, 30000, 90000)).toBeNull();
  });

  it("starts a new play when a repeated track restarts", () => {
    const tracker = new PlayTracker();
    tracker.onTrackStart(5, 200000);
    expect(advance(tracker, 0, 30000)).toEqual({ track_id: 5, played_ms: 30000 });
    tracker.onTrackStart(5, 200000); // repeat one: same track, new play
    expect(advance(tracker, 0, 29000)).toBeNull();
    expect(advance(tracker, 29000, 30000)).toEqual({ track_id: 5, played_ms: 30000 });
  });

  it("needs the full 30 s for a track without a known duration", () => {
    const tracker = new PlayTracker();
    tracker.onTrackStart(6, 0);
    expect(advance(tracker, 0, 29000)).toBeNull();
    expect(advance(tracker, 29000, 30000)).toEqual({ track_id: 6, played_ms: 30000 });
  });
});

describe("usePlayHistory", () => {
  function collectPosts(): Array<{ track_id: number; played_ms: number }> {
    const posts: Array<{ track_id: number; played_ms: number }> = [];
    mockFetch({
      "POST /api/history": (init) => {
        posts.push(JSON.parse(String(init?.body)));
        return new Response(null, { status: 204 });
      },
    });
    return posts;
  }

  it("posts once when the play reaches the threshold", async () => {
    const posts = collectPosts();
    renderWithProviders(<HistoryHarness />);
    usePlayer.getState().playContext([track(1)], 0, ctx);
    for (let ms = 1000; ms < 30000; ms += 1000) usePlayer.getState().setPosition(ms);
    await flush();
    expect(posts).toHaveLength(0);
    usePlayer.getState().setPosition(30000);
    await flush();
    expect(posts).toMatchObject([{ track_id: 1, played_ms: 30000, context: ctx }]);
    usePlayer.getState().setPosition(60000);
    await flush();
    expect(posts).toHaveLength(1);
  });

  it("does not count a seek jump", async () => {
    const posts = collectPosts();
    renderWithProviders(<HistoryHarness />);
    usePlayer.getState().playContext([track(1)], 0, ctx);
    for (let ms = 1000; ms <= 5000; ms += 1000) usePlayer.getState().setPosition(ms);
    usePlayer.getState().setPosition(65000); // 60 s jump
    for (let ms = 66000; ms <= 89000; ms += 1000) usePlayer.getState().setPosition(ms);
    await flush();
    expect(posts).toHaveLength(0);
  });

  it("starts a new play when the track restarts via repeat one", async () => {
    const posts = collectPosts();
    renderWithProviders(<HistoryHarness />);
    usePlayer.getState().playContext([track(1)], 0, ctx);
    for (let ms = 1000; ms <= 30000; ms += 1000) usePlayer.getState().setPosition(ms);
    await flush();
    expect(posts).toHaveLength(1);
    usePlayer.setState({ repeat: "one" });
    usePlayer.getState().ended(); // restarts at 0
    for (let ms = 1000; ms <= 30000; ms += 1000) usePlayer.getState().setPosition(ms);
    await flush();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ track_id: 1, played_ms: 30000 });
  });
});

describe("plays that move between devices", () => {
  it("counts nothing while another device plays", async () => {
    const posts: Play[] = [];
    mockFetch({ "POST /api/history": (init) => posts.push(JSON.parse(String(init?.body)) as Play) });
    renderWithProviders(<HistoryHarness />);
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.setState({ role: "remote" });
    for (let ms = 1000; ms <= 60000; ms += 1000) usePlayer.getState().setPosition(ms);
    await flush();
    expect(posts).toEqual([]);
  });

  it("does not count a play again that the other device has counted", () => {
    const tracker = new PlayTracker();
    tracker.onTakeover(1, 200000, 40000);
    expect(advance(tracker, 40000, 120000)).toBeNull();
  });

  it("adds the time heard on the other device before the threshold", () => {
    const tracker = new PlayTracker();
    tracker.onTakeover(1, 200000, 20000);
    expect(advance(tracker, 20000, 29000)).toBeNull();
    expect(advance(tracker, 29000, 30000)).toEqual({ track_id: 1, played_ms: 30000 });
  });
});
