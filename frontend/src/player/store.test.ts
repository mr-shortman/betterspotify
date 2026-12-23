import { beforeEach, describe, expect, it } from "vitest";
import { useConnection } from "../lib/connection";
import type { PlayerContext, Track } from "../lib/types";
import { firstPlayable } from "../offline/playable";
import { useOffline } from "../offline/store";
import { insertAfter, nextIndex, readyOnly, streamUrl, trackUrl } from "./queue";
import { currentTrack, resetPlayer, usePlayer } from "./store";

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

beforeEach(() => {
  resetPlayer();
  useConnection.setState({ online: true });
  useOffline.setState({ available: new Set<string>() });
});

describe("queue helpers", () => {
  it("computes next indexes", () => {
    expect(nextIndex(3, 2, "off")).toBeNull();
    expect(nextIndex(3, 2, "all")).toBe(0);
    expect(nextIndex(3, 0, "off")).toBe(1);
    expect(nextIndex(3, 1, "one")).toBe(2);
  });

  it("filters ready tracks and inserts after an index", () => {
    const a = track(1, { status: "pending" });
    const b = track(2);
    expect(readyOnly([a, b])).toEqual([b]);
    expect(insertAfter(["A", "B"], 0, ["X"])).toEqual(["A", "X", "B"]);
    expect(streamUrl(7)).toBe("/api/tracks/7/stream");
    expect(trackUrl(track(7, { youtube_id: "dQw4w9WgXcQ" }))).toBe(
      "/api/tracks/7/stream?v=dQw4w9WgXcQ",
    );
  });
});

describe("player store", () => {
  it("starts a context at the clicked ready track", () => {
    const pending = track(1, { status: "pending", title: "A" });
    const b = track(2, { title: "B" });
    const c = track(3, { title: "C" });
    usePlayer.getState().playContext([pending, b, c], 2, ctx);
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([2, 3]);
    expect(state.index).toBe(1);
    expect(state.isPlaying).toBe(true);
    expect(state.originalQueue).toBeNull();
    expect(state.positionMs).toBe(0);
    expect(state.context).toEqual(ctx);
    expect(currentTrack(state)?.id).toBe(3);
  });

  it("restarts after 3 seconds and goes back otherwise", () => {
    const a = track(1);
    const b = track(2);
    const c = track(3);
    usePlayer.getState().playContext([a, b, c], 0, ctx);
    usePlayer.setState({ index: 2, positionMs: 5000 });
    usePlayer.getState().previous();
    expect(usePlayer.getState().index).toBe(2);
    expect(usePlayer.getState().positionMs).toBe(0);
    expect(usePlayer.getState().seekRequest).toBe(0);

    usePlayer.setState({ positionMs: 1000 });
    usePlayer.getState().previous();
    expect(usePlayer.getState().index).toBe(1);
    expect(usePlayer.getState().positionMs).toBe(0);
  });

  it("inserts play-next and queued tracks before the rest of the context, starting empty ones", () => {
    const a = track(1);
    const b = track(2);
    const x = track(3);
    const y = track(4);
    usePlayer.getState().playContext([a, b], 0, ctx);
    usePlayer.getState().playNext([x]);
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 3, 2]);
    usePlayer.getState().addToQueue([y]);
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 3, 4, 2]);

    resetPlayer();
    usePlayer.getState().addToQueue([y]);
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([4]);
    expect(usePlayer.getState().index).toBe(0);
    expect(usePlayer.getState().isPlaying).toBe(true);
  });

  it("handles end of queue for repeat modes", () => {
    const a = track(1);
    const b = track(2);
    usePlayer.getState().playContext([a, b], 0, ctx);
    usePlayer.setState({ index: 1, positionMs: 1000, repeat: "one" });
    usePlayer.getState().ended();
    expect(usePlayer.getState().index).toBe(1);
    expect(usePlayer.getState().positionMs).toBe(0);
    expect(usePlayer.getState().isPlaying).toBe(true);

    usePlayer.setState({
      repeat: "off",
      positionMs: 1000,
      durationMs: 180000,
      waitingForNetwork: true,
    });
    usePlayer.getState().ended();
    expect(usePlayer.getState().isPlaying).toBe(false);
    expect(usePlayer.getState().index).toBe(1);
    expect(usePlayer.getState().positionMs).toBe(1000);
    expect(usePlayer.getState().durationMs).toBe(180000);
    expect(usePlayer.getState().waitingForNetwork).toBe(false);

    usePlayer.setState({ repeat: "all", isPlaying: true });
    usePlayer.getState().ended();
    expect(usePlayer.getState().index).toBe(0);
    expect(usePlayer.getState().isPlaying).toBe(true);
  });

  it("advances to a following track on natural end", () => {
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    usePlayer.setState({ positionMs: 180000, durationMs: 180000 });
    usePlayer.getState().ended();
    const state = usePlayer.getState();
    expect(state.index).toBe(1);
    expect(state.isPlaying).toBe(true);
    expect(state.positionMs).toBe(0);
    expect(state.durationMs).toBe(0);
  });

  it("wraps to the first track on next at the end of the queue", () => {
    const a = track(1);
    const b = track(2);
    const c = track(3);
    usePlayer.getState().playContext([a, b, c], 0, ctx);
    usePlayer.setState({ index: 2, positionMs: 42000, durationMs: 180000 });
    usePlayer.getState().next();
    const state = usePlayer.getState();
    expect(state.index).toBe(0);
    expect(state.isPlaying).toBe(true);
    expect(state.positionMs).toBe(0);
    expect(state.durationMs).toBe(0);
  });

  it("restarts a single-track queue on next", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.setState({ positionMs: 42000, durationMs: 180000 });
    usePlayer.getState().next();
    const state = usePlayer.getState();
    expect(state.index).toBe(0);
    expect(state.isPlaying).toBe(true);
    expect(state.positionMs).toBe(0);
    expect(state.seekRequest).toBe(0);
  });

  it("wraps next only to a playable track offline and stops when none is playable", () => {
    const a = track(1, { youtube_id: "A" });
    const b = track(2, { youtube_id: "B" });
    const c = track(3, { youtube_id: "C" });
    usePlayer.getState().playContext([a, b, c], 0, ctx);
    useConnection.setState({ online: false });
    useOffline.setState({ available: new Set(["B", "C"]) });
    usePlayer.setState({ index: 2, positionMs: 42000 });

    expect(firstPlayable({ queue: [a, b, c], index: 2, repeat: "off" })).toBe(1);
    usePlayer.getState().next();
    expect(usePlayer.getState().index).toBe(1);
    expect(usePlayer.getState().isPlaying).toBe(true);
    expect(usePlayer.getState().positionMs).toBe(0);

    useOffline.setState({ available: new Set(["B"]) });
    expect(firstPlayable({ queue: [a, b, c], index: 1, repeat: "off" })).toBe(1);

    useOffline.setState({ available: new Set<string>() });
    expect(firstPlayable({ queue: [a, b, c], index: 2, repeat: "off" })).toBeNull();
    usePlayer.setState({ index: 2, isPlaying: true });
    usePlayer.getState().next();
    expect(usePlayer.getState().isPlaying).toBe(false);
  });

  it("updates seek, volume and playback flags", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.getState().seek(4200);
    expect(usePlayer.getState().seekRequest).toBe(4200);
    usePlayer.getState().consumeSeek();
    expect(usePlayer.getState().seekRequest).toBeNull();
    usePlayer.getState().setVolume(2);
    expect(usePlayer.getState().volume).toBe(1);
    usePlayer.getState().setVolume(-1);
    expect(usePlayer.getState().volume).toBe(0);
    usePlayer.getState().toggle();
    expect(usePlayer.getState().isPlaying).toBe(false);
    usePlayer.getState().toggle();
    expect(usePlayer.getState().isPlaying).toBe(true);
    usePlayer.getState().pause();
    expect(usePlayer.getState().isPlaying).toBe(false);
    usePlayer.getState().play();
    expect(usePlayer.getState().isPlaying).toBe(true);
  });

  it("updates the source of queued tracks and keeps everything else", () => {
    usePlayer.getState().playContext([track(1), track(2, { status: "ready" })], 0, ctx);
    usePlayer.setState({ originalQueue: [track(1), track(2)], positionMs: 12000, index: 0 });
    const before = usePlayer.getState();
    usePlayer.getState().updateSource(2, "newid000001");
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.youtube_id)).toEqual(["vid00000001", "newid000001"]);
    expect(state.originalQueue?.map((item) => item.youtube_id)).toEqual([
      "vid00000001",
      "newid000001",
    ]);
    expect(state.index).toBe(0);
    expect(state.positionMs).toBe(12000);
    expect(state.queue[0]).toBe(before.queue[0]);

    const queue = state.queue;
    const originalQueue = state.originalQueue;
    usePlayer.getState().updateSource(99, "newid000002");
    expect(usePlayer.getState().queue).toBe(queue);
    expect(usePlayer.getState().originalQueue).toBe(originalQueue);
  });
});

describe("radio", () => {
  it("goes on with the track that plays, without starting it again", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 1, ctx);
    usePlayer.getState().addToQueue([track(9)]);
    usePlayer.setState({ positionMs: 42_000, durationMs: 180_000, seekRequest: null, repeat: "one", shuffle: true });
    usePlayer.getState().startRadio(track(2));
    const state = usePlayer.getState();
    expect(state.queue.map(({ id }) => id)).toEqual([2, 9]);
    expect(state.queue.map(({ queued }) => queued ?? false)).toEqual([false, true]);
    expect(state).toMatchObject({
      index: 0,
      positionMs: 42_000,
      durationMs: 180_000,
      seekRequest: null,
      isPlaying: true,
      repeat: "off",
      shuffle: false,
      context: { type: "radio", id: 2 },
    });
  });

  it("starts another track from the beginning", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.setState({ positionMs: 42_000 });
    usePlayer.getState().startRadio(track(2));
    expect(usePlayer.getState()).toMatchObject({ positionMs: 0, isPlaying: true, context: { type: "radio", id: 2 } });
    expect(currentTrack(usePlayer.getState())?.id).toBe(2);
  });

  it("knows that a liked song stays", () => {
    usePlayer.getState().playContext([track(1, { temporary: true })], 0, ctx);
    usePlayer.getState().updateLiked(1, true);
    expect(currentTrack(usePlayer.getState())).toMatchObject({ liked: true, temporary: false });
  });
});

describe("queue limit", () => {
  const many = Array.from({ length: 1500 }, (_, index) => track(index + 1));

  it("keeps up to 100 tracks before the clicked one and at most 1000", () => {
    usePlayer.getState().playContext(many, 700, ctx);
    const state = usePlayer.getState();
    expect(state.queue).toHaveLength(900);
    expect(state.index).toBe(100);
    expect(currentTrack(state)?.id).toBe(701);
    usePlayer.getState().playContext(many, 20, ctx);
    expect(usePlayer.getState().queue).toHaveLength(1000);
    expect(currentTrack(usePlayer.getState())?.id).toBe(21);
  });

  it("holds when tracks are added", () => {
    usePlayer.getState().playContext(many.slice(0, 1000), 500, ctx);
    usePlayer.getState().playNext([track(9001)]);
    const state = usePlayer.getState();
    expect(state.queue.length).toBeLessThanOrEqual(1000);
    expect(currentTrack(state)?.id).toBe(501);
    expect(state.queue[state.index + 1]?.id).toBe(9001);
  });
});
