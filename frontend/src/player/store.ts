import { create } from "zustand";
import { useConnection } from "../lib/connection";
import type { PlayerContext, PlayerNoticeCode, RepeatMode, Target, Track } from "../lib/types";
import { firstPlayable, isPlayable, nextPlayable } from "../offline/playable";
import { insertAfter, limitQueue, moveItem, readyOnly, shuffleRest } from "./queue";

/** Something the user should know about the active device; `key` tells repeated notices apart. */
export interface PlayerNotice {
  code: PlayerNoticeCode;
  name: string | null;
  key: string;
}

export interface PlayerStoreState {
  queue: Track[];
  originalQueue: Track[] | null;
  index: number;
  context: PlayerContext;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  shuffle: boolean;
  repeat: RepeatMode;
  seekRequest: number | null;
  waitingForNetwork: boolean;
  /** `remote`: another device makes the sound and this one only controls it (SPEC §5.2). */
  role: "local" | "remote";
  /** The active device of the session, also when it is this one. */
  target: Target | null;
  /** The device that was asked to take over the music. */
  pendingTarget: Target | null;
  notice: PlayerNotice | null;
}

export type FollowChange = Partial<Pick<PlayerStoreState, "index" | "isPlaying" | "positionMs">>;

export interface PlayerStore extends PlayerStoreState {
  playContext: (tracks: Track[], startIndex: number, context: PlayerContext) => void;
  playNext: (tracks: Track[]) => void;
  addToQueue: (tracks: Track[]) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  moveInQueue: (from: number, to: number) => void;
  removeFromQueue: (index: number) => void;
  /** Drops everything after the current track. */
  clearUpcoming: () => void;
  /** Jumps to a track that is already in the queue. */
  playFromQueue: (index: number) => void;
  removeTrackEverywhere: (trackId: number) => void;
  updateSource: (trackId: number, youtubeId: string) => void;
  /** The queue holds copies of the tracks, so a like has to be written into them. */
  updateLiked: (trackId: number, liked: boolean) => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  ended: () => void;
  seek: (ms: number) => void;
  /** The Android app did this by itself: a track ended, or a button of the notification was pressed. */
  follow: (change: FollowChange) => void;
  setVolume: (volume: number) => void;
  setPosition: (ms: number) => void;
  setDuration: (ms: number) => void;
  consumeSeek: () => void;
}

const initialState: PlayerStoreState = {
  queue: [],
  originalQueue: null,
  index: -1,
  context: { type: null, id: null },
  isPlaying: false,
  positionMs: 0,
  durationMs: 0,
  volume: 1,
  shuffle: false,
  repeat: "off",
  seekRequest: null,
  waitingForNetwork: false,
  role: "local",
  target: null,
  pendingTarget: null,
  notice: null,
};

/** One call of an action that belongs to the shared session; `run` applies it to the current state. */
export interface SessionAction {
  run: () => void;
  /** The track ended or failed: not something the user did. */
  automatic: boolean;
}

let recorder: ((action: SessionAction) => void) | null = null;
let automatic = false;

/** The recorder gets every action instead of the store and has to `run` it. */
export function setActionRecorder(next: ((action: SessionAction) => void) | null): void {
  recorder = next;
}

export function automatically(run: () => void): void {
  automatic = true;
  try {
    run();
  } finally {
    automatic = false;
  }
}

function shared<A extends unknown[]>(action: (...args: A) => void): (...args: A) => void {
  return (...args) => {
    if (recorder === null) action(...args);
    else recorder({ run: () => action(...args), automatic });
  };
}

export const usePlayer = create<PlayerStore>()((set, get) => ({
  ...initialState,

  playContext: shared((tracks: Track[], startIndex: number, context: PlayerContext) => {
    const clicked = tracks[startIndex];
    const playable = tracks.filter(isPlayable);
    if (playable.length === 0 && !useConnection.getState().online) return;
    let start = clicked ? playable.findIndex((track) => track.id === clicked.id) : -1;
    if (start < 0) {
      start = playable.length > 0 ? Math.min(Math.max(startIndex, 0), playable.length - 1) : -1;
    }
    const { queue, index } = limitQueue(playable, start);
    // The engine only loads another track; the one that is loaded has to go back to its beginning.
    const again = queue[index] !== undefined && queue[index].id === currentTrack(get())?.id;
    set({
      queue,
      originalQueue: null,
      index,
      context,
      isPlaying: queue.length > 0,
      positionMs: 0,
      durationMs: again ? get().durationMs : 0,
      seekRequest: again ? 0 : null,
      shuffle: false,
      waitingForNetwork: false,
    });
  }),

  playNext: shared((tracks: Track[]) => {
    const ready = readyOnly(tracks);
    if (ready.length === 0) return;
    const state = get();
    if (state.queue.length === 0) {
      set({ queue: limitQueue(ready, 0).queue, index: 0, positionMs: 0, durationMs: 0, isPlaying: true, originalQueue: null, shuffle: false, waitingForNetwork: false });
      return;
    }
    const { queue, index } = limitQueue(insertAfter(state.queue, state.index, ready), state.index);
    if (state.shuffle && state.originalQueue) {
      const current = currentTrack(state);
      const at = current
        ? Math.max(0, state.originalQueue.findIndex((track) => track.id === current.id))
        : state.index;
      const original = limitQueue(insertAfter(state.originalQueue, at, ready), at).queue;
      set({ queue, index, originalQueue: original });
    } else {
      set({ queue, index });
    }
  }),

  addToQueue: shared((tracks: Track[]) => {
    const ready = readyOnly(tracks);
    if (ready.length === 0) return;
    const state = get();
    if (state.queue.length === 0) {
      set({ queue: limitQueue(ready, 0).queue, index: 0, positionMs: 0, durationMs: 0, isPlaying: true, originalQueue: null, shuffle: false, waitingForNetwork: false });
      return;
    }
    const { queue, index } = limitQueue([...state.queue, ...ready], state.index);
    if (state.shuffle && state.originalQueue) {
      const current = currentTrack(state);
      const at = state.originalQueue.findIndex((track) => track.id === current?.id);
      set({ queue, index, originalQueue: limitQueue([...state.originalQueue, ...ready], at).queue });
    } else {
      set({ queue, index });
    }
  }),

  toggleShuffle: shared(() => {
    const state = get();
    if (state.shuffle) {
      const original = state.originalQueue ?? state.queue;
      const current = currentTrack(state);
      let index = current ? original.findIndex((track) => track.id === current.id) : -1;
      if (index < 0) index = Math.min(Math.max(state.index, -1), original.length - 1);
      set({ queue: original, index, originalQueue: null, shuffle: false });
      return;
    }
    set({ originalQueue: state.queue, shuffle: true, queue: shuffleRest(state.queue, state.index) });
  }),

  cycleRepeat: shared(() => {
    const order: RepeatMode[] = ["off", "all", "one"];
    const state = get();
    set({ repeat: order[(order.indexOf(state.repeat) + 1) % order.length] });
  }),

  moveInQueue: shared((from: number, to: number) => {
    const state = get();
    if (from === to || from < 0 || to < 0 || from >= state.queue.length || to >= state.queue.length) return;
    if (state.index >= 0 && (from <= state.index || to <= state.index)) return;
    set({ queue: moveItem(state.queue, from, to) });
  }),

  removeFromQueue: shared((index: number) => {
    const state = get();
    if (index < 0 || index >= state.queue.length || index === state.index) return;
    const removed = state.queue[index];
    let originalQueue = state.originalQueue;
    if (originalQueue && removed) {
      let dropped = false;
      originalQueue = originalQueue.filter((track) => {
        if (!dropped && track.id === removed.id) {
          dropped = true;
          return false;
        }
        return true;
      });
    }
    set({
      queue: state.queue.filter((_, position) => position !== index),
      originalQueue,
      ...(index < state.index ? { index: state.index - 1 } : {}),
    });
  }),

  clearUpcoming: shared(() => {
    const state = get();
    const queue = state.queue.slice(0, state.index + 1);
    if (queue.length === state.queue.length) return;
    const kept = new Set(queue.map((track) => track.id));
    set({ queue, originalQueue: state.originalQueue?.filter((track) => kept.has(track.id)) ?? null });
  }),

  playFromQueue: shared((index: number) => {
    const state = get();
    const track = state.queue[index];
    if (!track) return;
    const again = track.id === currentTrack(state)?.id;
    set({
      index,
      isPlaying: true,
      positionMs: 0,
      durationMs: again ? state.durationMs : 0,
      seekRequest: again ? 0 : null,
      waitingForNetwork: false,
    });
  }),

  removeTrackEverywhere: (trackId) => {
    const state = get();
    const current = currentTrack(state);
    const queue = state.queue.filter((track) => track.id !== trackId);
    let index: number;
    let isPlaying: boolean;
    let positionMs: number;
    let durationMs: number;
    if (current?.id === trackId) {
      let found = -1;
      for (let step = 0; step < state.queue.length; step += 1) {
        let position = state.index + 1 + step;
        if (position >= state.queue.length) {
          if (state.repeat !== "all") break;
          position -= state.queue.length;
        }
        const candidate = state.queue[position];
        if (!candidate || candidate.id === trackId) continue;
        found = position;
        break;
      }
      if (found < 0) {
        index = queue.length > 0 ? queue.length - 1 : -1;
        isPlaying = false;
      } else {
        const removedBefore = state.queue
          .slice(0, found)
          .filter((track) => track.id === trackId).length;
        index = found - removedBefore;
        isPlaying = state.isPlaying;
      }
      positionMs = 0;
      durationMs = 0;
    } else {
      const removedBefore =
        state.index >= 0
          ? state.queue.slice(0, state.index).filter((track) => track.id === trackId).length
          : 0;
      index = state.index >= 0 ? state.index - removedBefore : -1;
      isPlaying = state.isPlaying;
      positionMs = state.positionMs;
      durationMs = state.durationMs;
    }
    set({
      queue,
      originalQueue: state.originalQueue
        ? state.originalQueue.filter((track) => track.id !== trackId)
        : null,
      index,
      isPlaying,
      positionMs,
      durationMs,
      ...(current?.id === trackId ? { waitingForNetwork: false } : {}),
    });
  },

  updateSource: (trackId, youtubeId) => {
    const state = get();
    function update(list: Track[]): Track[] {
      let changed = false;
      const next = list.map((track) => {
        if (track.id !== trackId || track.youtube_id === youtubeId) return track;
        changed = true;
        return { ...track, youtube_id: youtubeId };
      });
      return changed ? next : list;
    }
    const queue = update(state.queue);
    const originalQueue = state.originalQueue ? update(state.originalQueue) : null;
    if (queue === state.queue && originalQueue === state.originalQueue) return;
    set({ queue, originalQueue });
  },

  updateLiked: (trackId, liked) => {
    const update = (list: Track[]) => list.map((track) => (track.id === trackId ? { ...track, liked } : track));
    const state = get();
    set({ queue: update(state.queue), originalQueue: state.originalQueue ? update(state.originalQueue) : null });
  },

  play: shared(() => {
    if (currentTrack(get())) set({ isPlaying: true });
  }),

  pause: shared(() => set({ isPlaying: false })),

  toggle: shared(() => {
    const state = get();
    if (!currentTrack(state)) return;
    set({ isPlaying: !state.isPlaying });
  }),

  next: shared(() => {
    const state = get();
    let next = nextPlayable(state);
    if (next === null) {
      next = firstPlayable(state);
      if (next === null) {
        set({ isPlaying: false, positionMs: 0, durationMs: 0, waitingForNetwork: false });
        return;
      }
    }
    set({
      index: next,
      positionMs: 0,
      durationMs: 0,
      waitingForNetwork: false,
      ...(state.queue[next]?.id === currentTrack(state)?.id ? { seekRequest: 0 } : {}),
    });
  }),

  previous: shared(() => {
    const state = get();
    if (state.positionMs > 3000) {
      set({ positionMs: 0, seekRequest: 0 });
      return;
    }
    if (state.index > 0) {
      set({ index: state.index - 1, positionMs: 0, durationMs: 0, waitingForNetwork: false });
      return;
    }
    set({ positionMs: 0, seekRequest: 0 });
  }),

  ended: () =>
    automatically(
      shared(() => {
        const state = get();
        if (state.repeat === "one") {
          set({ positionMs: 0, seekRequest: 0, isPlaying: true });
          return;
        }
        const next = nextPlayable(state);
        if (next === null) {
          set({ isPlaying: false, waitingForNetwork: false });
          return;
        }
        set({ index: next, positionMs: 0, durationMs: 0, waitingForNetwork: false });
      }),
    ),

  seek: shared((ms: number) => {
    const value = Math.max(0, ms);
    set({ seekRequest: value, positionMs: value });
  }),

  follow: shared((change: FollowChange) => {
    set({ ...change, ...(change.index !== undefined ? { durationMs: 0, waitingForNetwork: false } : {}) });
  }),

  setVolume: (volume) => set({ volume: Math.min(1, Math.max(0, volume)) }),
  setPosition: (ms) => set({ positionMs: ms }),
  setDuration: (ms) => set({ durationMs: ms }),
  consumeSeek: () => set({ seekRequest: null }),
}));

export function currentTrack(state: Pick<PlayerStoreState, "queue" | "index">): Track | null {
  if (state.index < 0) return null;
  return state.queue[state.index] ?? null;
}

export function resetPlayer(): void {
  usePlayer.setState(initialState);
}
