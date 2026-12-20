import { create } from "zustand";
import type { PlayerContext, RepeatMode, Track } from "../lib/types";
import { insertAfter, nextIndex, readyOnly } from "./queue";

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
}

export interface PlayerStore extends PlayerStoreState {
  playContext: (tracks: Track[], startIndex: number, context: PlayerContext) => void;
  playNext: (tracks: Track[]) => void;
  addToQueue: (tracks: Track[]) => void;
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
};

export const usePlayer = create<PlayerStore>()((set, get) => ({
  ...initialState,

  playContext: (tracks, startIndex, context) => {
    const clicked = tracks[startIndex];
    const queue = readyOnly(tracks);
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
    });
  },

  playNext: (tracks) => {
    const ready = readyOnly(tracks);
    if (ready.length === 0) return;
    const state = get();
    if (state.queue.length === 0) {
      set({ queue: ready, index: 0, positionMs: 0, durationMs: 0, isPlaying: true });
      return;
    }
    set({ queue: insertAfter(state.queue, state.index, ready) });
  },

  addToQueue: (tracks) => {
    const ready = readyOnly(tracks);
    if (ready.length === 0) return;
    const state = get();
    if (state.queue.length === 0) {
      set({ queue: ready, index: 0, positionMs: 0, durationMs: 0, isPlaying: true });
      return;
    }
    set({ queue: [...state.queue, ...ready] });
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
    const next = nextIndex(state.queue.length, state.index, state.repeat);
    if (next === null) {
      set({ isPlaying: false, positionMs: 0, durationMs: 0 });
      return;
    }
    set({ index: next, positionMs: 0, durationMs: 0 });
  },

  previous: () => {
    const state = get();
    if (state.positionMs > 3000) {
      set({ positionMs: 0, seekRequest: 0 });
      return;
    }
    if (state.index > 0) {
      set({ index: state.index - 1, positionMs: 0, durationMs: 0 });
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
    const next = nextIndex(state.queue.length, state.index, state.repeat);
    if (next === null) {
      set({ isPlaying: false, positionMs: 0, durationMs: 0 });
      return;
    }
    set({ index: next, positionMs: 0, durationMs: 0 });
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
