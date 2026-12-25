/** Task 035: shuffle and repeat semantics, queue reordering and removal. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerContext, Track } from "../lib/types";
import { moveItem, shuffleRest } from "./queue";
import { currentTrack, playAll, resetPlayer, usePlayer } from "./store";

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

/** Deterministic LCG so shuffle tests do not depend on Math.random. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

beforeEach(() => {
  resetPlayer();
});

describe("shuffleRest", () => {
  it("keeps the head in place and permutes the rest", () => {
    const list = [track(1), track(2), track(3), track(4), track(5)];
    const shuffled = shuffleRest(list, 1, seededRandom(42));
    expect(shuffled.map((item) => item.id).slice(0, 2)).toEqual([1, 2]);
    expect(shuffled.map((item) => item.id).slice(2).sort()).toEqual([3, 4, 5]);
    expect(list.map((item) => item.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it("shuffles the whole list without a current track and leaves short lists alone", () => {
    const list = [track(1), track(2), track(3)];
    const shuffled = shuffleRest(list, -1, seededRandom(7));
    expect(shuffled.map((item) => item.id).sort()).toEqual([1, 2, 3]);
    expect(shuffleRest([track(1)], 0)).toEqual([track(1)]);
    expect(shuffleRest([], 0)).toEqual([]);
  });
});

describe("moveItem", () => {
  it("moves an item and ignores invalid positions", () => {
    expect(moveItem(["a", "b", "c", "d"], 1, 3)).toEqual(["a", "c", "d", "b"]);
    expect(moveItem(["a", "b", "c"], 1, 1)).toEqual(["a", "b", "c"]);
    expect(moveItem(["a", "b", "c"], -1, 1)).toEqual(["a", "b", "c"]);
    expect(moveItem(["a", "b", "c"], 0, 5)).toEqual(["a", "b", "c"]);
  });
});

describe("setShuffle", () => {
  it("shuffles the rest and restores the original order with the same current track", () => {
    const tracks = [track(1), track(2), track(3), track(4), track(5)];
    usePlayer.getState().playContext(tracks, 1, ctx);
    usePlayer.getState().setShuffle("on");

    const shuffled = usePlayer.getState();
    expect(shuffled.shuffle).toBe(true);
    expect(shuffled.originalQueue?.map((item) => item.id)).toEqual([1, 2, 3, 4, 5]);
    expect(shuffled.queue.map((item) => item.id).slice(0, 2)).toEqual([1, 2]);
    expect(shuffled.queue.map((item) => item.id).slice(2).sort()).toEqual([3, 4, 5]);

    usePlayer.getState().setShuffle("off");
    const restored = usePlayer.getState();
    expect(restored.shuffle).toBe(false);
    expect(restored.originalQueue).toBeNull();
    expect(restored.queue.map((item) => item.id)).toEqual([1, 2, 3, 4, 5]);
    expect(restored.index).toBe(1);
    expect(currentTrack(restored)?.id).toBe(2);
  });

  it("keeps tracks added while shuffled after the current one when restored", () => {
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    usePlayer.getState().setShuffle("on");
    usePlayer.getState().addToQueue([track(6)]);
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 6, 2]);
    expect(usePlayer.getState().originalQueue?.map((item) => item.id)).toEqual([1, 2]);

    usePlayer.getState().setShuffle("off");
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 6, 2]);
    expect(usePlayer.getState().index).toBe(0);
  });

  it("keeps play-next tracks when restored", () => {
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    usePlayer.getState().setShuffle("on");
    usePlayer.getState().playNext([track(3)]);
    usePlayer.getState().setShuffle("off");
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 3, 2]);
  });

  it("shuffles a long list as a whole", () => {
    usePlayer.getState().setShuffle("on");
    const tracks = Array.from({ length: 3000 }, (_, position) => track(position + 1));
    usePlayer.getState().playContext(tracks, 1500, ctx);
    const { queue, index, originalQueue, shuffle } = usePlayer.getState();
    const ids = queue.map((item) => item.id);
    expect([shuffle, index, ids[0], ids.length]).toEqual([true, 0, 1501, 1000]);
    expect(ids.some((id) => id > 2500) && ids.some((id) => id < 500)).toBe(true);
    expect(originalQueue?.map((item) => item.id)).toEqual([...ids].sort((a, b) => a - b));
  });
});

describe("playAll", () => {
  const tracks = [track(1), track(2), track(3), track(4)];

  it("begins with the first track without shuffle", () => {
    playAll(tracks, ctx);
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 2, 3, 4]);
    expect(usePlayer.getState().shuffle).toBe(false);
  });

  it("begins with any track when shuffle is on", () => {
    usePlayer.getState().setShuffle("on");
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    playAll(tracks, ctx);
    vi.restoreAllMocks();
    const { queue, index, shuffle } = usePlayer.getState();
    expect(queue[index]?.id).toBe(3);
    expect(queue.map((item) => item.id).sort()).toEqual([1, 2, 3, 4]);
    expect(shuffle).toBe(true);
  });
});

describe("cycleRepeat", () => {
  it("cycles off, all and one", () => {
    expect(usePlayer.getState().repeat).toBe("off");
    usePlayer.getState().cycleRepeat();
    expect(usePlayer.getState().repeat).toBe("all");
    usePlayer.getState().cycleRepeat();
    expect(usePlayer.getState().repeat).toBe("one");
    usePlayer.getState().cycleRepeat();
    expect(usePlayer.getState().repeat).toBe("off");
  });
});

describe("moveInQueue", () => {
  it("moves upcoming tracks and ignores the current track", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3), track(4)], 0, ctx);
    usePlayer.getState().moveInQueue(2, 3);
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 2, 4, 3]);

    usePlayer.getState().moveInQueue(0, 1);
    usePlayer.getState().moveInQueue(1, 0);
    usePlayer.getState().moveInQueue(2, 9);
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 2, 4, 3]);
  });
});

describe("removeFromQueue", () => {
  it("removes an upcoming track but not the current one", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, ctx);
    usePlayer.getState().removeFromQueue(1);
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 3]);

    usePlayer.getState().removeFromQueue(0);
    usePlayer.getState().removeFromQueue(5);
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 3]);
  });

  it("keeps the removal when shuffle is turned off again", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, ctx);
    usePlayer.getState().setShuffle("on");
    const shuffled = usePlayer.getState();
    const removedId = shuffled.queue[1]?.id;
    expect(removedId).toBeDefined();
    usePlayer.getState().removeFromQueue(1);
    expect(usePlayer.getState().queue).toHaveLength(2);

    usePlayer.getState().setShuffle("off");
    const state = usePlayer.getState();
    expect(state.queue).toHaveLength(2);
    expect(state.queue.map((item) => item.id)).not.toContain(removedId);
    expect(currentTrack(state)?.id).toBe(1);
  });
});

describe("removeTrackEverywhere", () => {
  it("continues with the next track when the current one is deleted", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, ctx);
    usePlayer.getState().removeTrackEverywhere(1);
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([2, 3]);
    expect(state.index).toBe(0);
    expect(currentTrack(state)?.id).toBe(2);
    expect(state.isPlaying).toBe(true);
  });

  it("keeps playing when a non-current track is deleted", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, ctx);
    usePlayer.getState().removeTrackEverywhere(2);
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([1, 3]);
    expect(state.index).toBe(0);
    expect(currentTrack(state)?.id).toBe(1);
  });

  it("stops and keeps the last remaining track when the current one was the last", () => {
    usePlayer.getState().playContext([track(1), track(2)], 1, ctx);
    usePlayer.getState().removeTrackEverywhere(2);
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([1]);
    expect(state.index).toBe(0);
    expect(currentTrack(state)?.id).toBe(1);
    expect(state.isPlaying).toBe(false);
  });

  it("empties the queue and stops when only copies of the current track remain", () => {
    usePlayer.getState().playContext([track(1), track(1)], 0, ctx);
    usePlayer.getState().removeTrackEverywhere(1);
    const state = usePlayer.getState();
    expect(state.queue).toEqual([]);
    expect(state.index).toBe(-1);
    expect(state.isPlaying).toBe(false);
  });

  it("stops on the last remaining track when duplicate copies of the current one follow", () => {
    usePlayer.getState().playContext([track(2), track(1), track(1)], 1, ctx);
    usePlayer.getState().removeTrackEverywhere(1);
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([2]);
    expect(state.index).toBe(0);
    expect(currentTrack(state)?.id).toBe(2);
    expect(state.isPlaying).toBe(false);
  });

  it("wraps to a remaining track when repeat is all", () => {
    usePlayer.getState().playContext([track(2), track(1), track(1)], 1, ctx);
    usePlayer.getState().cycleRepeat();
    usePlayer.getState().removeTrackEverywhere(1);
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([2]);
    expect(state.index).toBe(0);
    expect(currentTrack(state)?.id).toBe(2);
    expect(state.isPlaying).toBe(true);
  });
});