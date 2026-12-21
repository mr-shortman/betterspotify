import { create } from "zustand";
import { useConnection } from "../lib/connection";
import type { PlayerContext, RepeatMode, Track } from "../lib/types";
import { firstPlayable, isPlayable, nextPlayable } from "../offline/playable";
import { insertAfter, moveItem, readyOnly, shuffleRest } from "./queue";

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
}

export interface PlayerStore extends PlayerStoreState {
  playContext: (tracks: Track[], startIndex: number, context: PlayerContext) => void;
  playNext: (tracks: Track[]) => void;
  addToQueue: (tracks: Track[]) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  moveInQueue: (from: number, to: number) => void;
  removeFromQueue: (index: number) => void;
  removeTrackEverywhere: (trackId: number) => void;
  updateSource: (trackId: number, youtubeId: string) => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  ended: () => void;
  seek: (ms: number) => void;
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
};

export const usePlayer = create<PlayerStore>()((set, get) => ({
  ...initialState,

  playContext: (tracks, startIndex, context) => {
    const clicked = tracks[startIndex];
    const queue = tracks.filter(isPlayable);
    if (queue.length === 0 && !useConnection.getState().online) return;
    let index = clicked ? queue.findIndex((track) => track.id === clicked.id) : -1;
    if (index < 0) {
      index = queue.length > 0 ? Math.min(Math.max(startIndex, 0), queue.length - 1) : -1;
    }
    set({
      queue,
      originalQueue: null,
      index,
      context,
      isPlaying: queue.length > 0,
      positionMs: 0,
      durationMs: 0,
      seekRequest: null,
      shuffle: false,
      waitingForNetwork: false,
    });
  },

  playNext: (tracks) => {
    const ready = readyOnly(tracks);
    if (ready.length === 0) return;
    const state = get();
    if (state.queue.length === 0) {
      set({ queue: ready, index: 0, positionMs: 0, durationMs: 0, isPlaying: true, originalQueue: null, shuffle: false, waitingForNetwork: false });
      return;
    }
    const queue = insertAfter(state.queue, state.index, ready);
    if (state.shuffle && state.originalQueue) {
      const current = currentTrack(state);
      const at = current
        ? Math.max(0, state.originalQueue.findIndex((track) => track.id === current.id))
        : state.index;
      set({ queue, originalQueue: insertAfter(state.originalQueue, at, ready) });
    } else {
      set({ queue });
    }
  },

  addToQueue: (tracks) => {
    const ready = readyOnly(tracks);
    if (ready.length === 0) return;
    const state = get();
    if (state.queue.length === 0) {
      set({ queue: ready, index: 0, positionMs: 0, durationMs: 0, isPlaying: true, originalQueue: null, shuffle: false, waitingForNetwork: false });
      return;
    }
    if (state.shuffle && state.originalQueue) {
      set({ queue: [...state.queue, ...ready], originalQueue: [...state.originalQueue, ...ready] });
    } else {
      set({ queue: [...state.queue, ...ready] });
    }
  },

  toggleShuffle: () => {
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
  },

  cycleRepeat: () => {
    const order: RepeatMode[] = ["off", "all", "one"];
    const state = get();
    set({ repeat: order[(order.indexOf(state.repeat) + 1) % order.length] });
  },

  moveInQueue: (from, to) => {
    const state = get();
    if (from === to || from < 0 || to < 0 || from >= state.queue.length || to >= state.queue.length) return;
    if (state.index >= 0 && (from <= state.index || to <= state.index)) return;
    set({ queue: moveItem(state.queue, from, to) });
  },

  removeFromQueue: (index) => {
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
    set({ queue: state.queue.filter((_, position) => position !== index), originalQueue });
  },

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

  play: () => {
    if (currentTrack(get())) set({ isPlaying: true });
  },

  pause: () => set({ isPlaying: false }),

  toggle: () => {
    const state = get();
    if (!currentTrack(state)) return;
    set({ isPlaying: !state.isPlaying });
  },

  next: () => {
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
      ...(next === state.index ? { seekRequest: 0 } : {}),
    });
  },

  previous: () => {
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
  },

  ended: () => {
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
  },

  seek: (ms) => {
    const value = Math.max(0, ms);
    set({ seekRequest: value, positionMs: value });
  },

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
