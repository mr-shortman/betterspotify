import { create } from "zustand";
import { useConnection } from "../lib/connection";
import type { PlayerContext, PlayerNoticeCode, RepeatMode, Target, Track } from "../lib/types";
import { firstPlayable, isPlayable, nextPlayable, previousPlayable } from "../offline/playable";
import { coverId } from "../tracks/coverId";
import {
  beginAgain,
  contextOnly,
  contextPosition,
  insertAfter,
  limitQueue,
  MAX_QUEUE,
  moveItem,
  nextRepeat,
  queuedEnd,
  readyOnly,
  shuffledContext,
  shuffleRest,
  suggestedIds,
  withQueued,
  type QueueTrack,
  type ShuffleMode,
} from "./queue";

/** Something the user should know about the active device; `key` tells repeated notices apart. */
export interface PlayerNotice {
  /** `not_downloaded` only comes from this page. */
  code: PlayerNoticeCode | "not_downloaded";
  name: string | null;
  key: string;
}

export interface PlayerStoreState {
  queue: QueueTrack[];
  /** The context before it was shuffled, without what the user queued. */
  originalQueue: Track[] | null;
  index: number;
  context: PlayerContext;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  shuffle: boolean;
  /** Only together with `shuffle`. */
  smartShuffle: boolean;
  repeat: RepeatMode;
  seekRequest: number | null;
  waitingForNetwork: boolean;
  /**
   * `remote`: another device makes the sound and this one only controls it. `party`: the store shows the party
   * (`party/sync.ts`), and the actions go to it instead of the own session.
   */
  role: "local" | "remote" | "party";
  /** Only in a party: this page is one of its speakers. */
  speaking: boolean;
  /** The active device of the session, also when it is this one. */
  target: Target | null;
  /** The device that was asked to take over the music. */
  pendingTarget: Target | null;
  notice: PlayerNotice | null;
}

export interface PlayerStore extends PlayerStoreState {
  /**
   * Shuffle stays on: the track at `startIndex` begins and all others follow in any order. Only a radio has its own order.
   * To play a list as a whole see `playAll`.
   */
  playContext: (tracks: Track[], startIndex: number, context: PlayerContext) => void;
  /** The radio of a track begins with the track; when it plays already it goes on where it is. */
  startRadio: (track: Track) => void;
  playNext: (tracks: Track[]) => void;
  addToQueue: (tracks: Track[]) => void;
  setShuffle: (mode: ShuffleMode) => void;
  /** A suggestion of the smart shuffle was added to `list`; when that plays, the track is part of it from now on. */
  acceptSuggestion: (trackId: number, list: PlayerContext) => void;
  cycleRepeat: () => void;
  moveInQueue: (from: number, to: number) => void;
  removeFromQueue: (index: number) => void;
  /** Drops what comes after the current track: what the user queued, the rest of the context, or both. */
  clearUpcoming: (part?: "all" | "queued" | "context") => void;
  /** Jumps to a track that is already in the queue. */
  playFromQueue: (index: number) => void;
  removeTrackEverywhere: (trackId: number) => void;
  /** Another audio or another cover, as far as they are given. */
  updateSource: (trackId: number, youtubeId: string, cover?: Partial<Pick<Track, "cover_id" | "cover_color" | "source_audio">>) => void;
  /** The queue holds copies of the tracks, so a like has to be written into them. */
  updateLiked: (trackId: number, liked: boolean) => void;
  /** A song of the radio stays in the library. */
  updateKept: (trackId: number) => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  /** The track before, also when the current one has played for a while. */
  previousTrack: () => void;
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
  smartShuffle: false,
  repeat: "off",
  seekRequest: null,
  waitingForNetwork: false,
  role: "local",
  speaking: false,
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

type SharedAction =
  | "playContext"
  | "startRadio"
  | "playNext"
  | "addToQueue"
  | "setShuffle"
  | "acceptSuggestion"
  | "cycleRepeat"
  | "moveInQueue"
  | "removeFromQueue"
  | "clearUpcoming"
  | "playFromQueue"
  | "play"
  | "pause"
  | "toggle"
  | "next"
  | "previous"
  | "previousTrack"
  | "ended"
  | "seek";

/** What the actions of the store do in a party. */
export type PartyActions = Pick<PlayerStore, SharedAction>;

let party: PartyActions | null = null;

export function setPartyActions(next: PartyActions | null): void {
  party = next;
}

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

function shared<K extends SharedAction>(name: K, action: PlayerStore[K]): (...args: Parameters<PlayerStore[K]>) => void {
  const run = action as (...args: Parameters<PlayerStore[K]>) => void;
  return (...args) => {
    if (party !== null) (party[name] as typeof run)(...args);
    else if (recorder === null) run(...args);
    else recorder({ run: () => run(...args), automatic });
  };
}

/** Puts tracks of the user at a position of the queue; an empty queue starts with them. */
function enqueue(state: PlayerStoreState, at: number, tracks: Track[]): Partial<PlayerStoreState> {
  const added = readyOnly(tracks).map((track) => withQueued(track, true));
  if (added.length === 0) return {};
  if (state.queue.length > 0) return limitQueue(insertAfter(state.queue, at - 1, added), state.index);
  return {
    queue: limitQueue(added, 0).queue,
    originalQueue: state.shuffle ? [] : null,
    index: 0,
    positionMs: 0,
    durationMs: 0,
    isPlaying: true,
    waitingForNetwork: false,
  };
}

export const usePlayer = create<PlayerStore>()((set, get) => ({
  ...initialState,

  playContext: shared("playContext", (tracks: Track[], startIndex: number, context: PlayerContext) => {
    const clicked = tracks[startIndex];
    const playable = tracks.filter(isPlayable).map((track) => withQueued(track, false));
    if (playable.length === 0 && !useConnection.getState().online) return;
    let start = clicked ? playable.findIndex((track) => track.id === clicked.id) : -1;
    if (start < 0) {
      start = playable.length > 0 ? Math.min(Math.max(startIndex, 0), playable.length - 1) : -1;
    }
    // What the user queued stays and plays after the first track of the new context.
    const state = get();
    const queued = state.queue.slice(state.index + 1, queuedEnd(state.queue, state.index));
    const shuffled =
      state.shuffle && context.type !== "radio" ? shuffledContext(playable, start, MAX_QUEUE - queued.length) : null;
    const first = shuffled ? Math.min(start, 0) : start;
    const { queue, index } = limitQueue(
      insertAfter(shuffled?.queue ?? playable, first, queued),
      first < 0 && queued.length > 0 ? 0 : first,
    );
    // The engine only loads another track; the one that is loaded has to go back to its beginning.
    const again = queue[index] !== undefined && queue[index].id === currentTrack(get())?.id;
    set({
      queue,
      originalQueue: shuffled?.original ?? null,
      index,
      context,
      isPlaying: queue.length > 0,
      positionMs: 0,
      durationMs: again ? get().durationMs : 0,
      seekRequest: again ? 0 : null,
      shuffle: shuffled !== null,
      smartShuffle: shuffled !== null && state.smartShuffle,
      waitingForNetwork: false,
    });
  }),

  startRadio: shared("startRadio", (track: Track) => {
    const state = get();
    const again = currentTrack(state)?.id === track.id;
    const queued = state.queue.slice(state.index + 1, queuedEnd(state.queue, state.index));
    set({
      queue: [withQueued(track, false), ...queued],
      originalQueue: null,
      index: 0,
      context: { type: "radio", id: track.id },
      isPlaying: true,
      shuffle: false,
      smartShuffle: false,
      // Otherwise the first song would never end.
      repeat: "off",
      waitingForNetwork: false,
      ...(again ? {} : { positionMs: 0, durationMs: 0, seekRequest: null }),
    });
  }),

  playNext: shared("playNext", (tracks: Track[]) => set(enqueue(get(), get().index + 1, tracks))),

  addToQueue: shared("addToQueue", (tracks: Track[]) => set(enqueue(get(), queuedEnd(get().queue, get().index), tracks))),

  setShuffle: shared("setShuffle", (mode: ShuffleMode) => {
    const state = get();
    const smart = mode === "smart";
    if ((mode !== "off") === state.shuffle) {
      if (smart) set({ smartShuffle: true });
      return;
    }
    // Only the context is shuffled, what is queued keeps its order and place.
    const end = queuedEnd(state.queue, state.index);
    if (!state.shuffle) {
      const next = [...state.queue.slice(0, end), ...contextOnly(state.queue.slice(end))];
      const queue = shuffleRest(next, end - 1);
      set({ originalQueue: contextOnly(state.queue), shuffle: true, smartShuffle: smart, queue });
      return;
    }
    const original = state.originalQueue ?? contextOnly(state.queue);
    const at = contextPosition(state.queue, state.index, original);
    // A queued track or a suggestion that plays now is not part of the original order.
    const current = currentTrack(state);
    const isLoose = current !== null && (current.queued || !original.some((track) => track.id === current.id));
    const queued = state.queue.slice(isLoose ? state.index : state.index + 1, end);
    set({
      ...limitQueue(insertAfter(original, at, queued), isLoose ? at + 1 : at),
      originalQueue: null,
      shuffle: false,
      smartShuffle: false,
    });
  }),

  acceptSuggestion: shared("acceptSuggestion", (trackId: number, list: PlayerContext) => {
    const { queue, originalQueue, smartShuffle, context } = get();
    if (context.type !== list.type || context.id !== list.id) return;
    if (originalQueue === null || !suggestedIds(queue, originalQueue, smartShuffle).has(trackId)) return;
    // The end is where the playlist has it, too.
    const track = queue.find((item) => item.id === trackId) as Track;
    set({ originalQueue: [...originalQueue, track].slice(-MAX_QUEUE) });
  }),

  cycleRepeat: shared("cycleRepeat", () => set({ repeat: nextRepeat(get().repeat) })),

  moveInQueue: shared("moveInQueue", (from: number, to: number) => {
    const state = get();
    if (from === to || from < 0 || to < 0 || from >= state.queue.length || to >= state.queue.length) return;
    if (state.index >= 0 && (from <= state.index || to <= state.index)) return;
    const track = state.queue[from] as QueueTrack;
    const queue = moveItem(state.queue, from, to);
    // It becomes queued or part of the context like the track whose place it takes.
    const queued = state.queue[to]?.queued ?? false;
    queue[to] = withQueued(track, queued);
    let { originalQueue } = state;
    if (originalQueue && queued !== (track.queued ?? false)) {
      originalQueue = queued
        ? withoutFirst(originalQueue, track.id)
        : insertAfter(originalQueue, contextPosition(state.queue, state.index, originalQueue), [track]).slice(0, MAX_QUEUE);
    }
    set({ queue, originalQueue });
  }),

  removeFromQueue: shared("removeFromQueue", (index: number) => {
    const state = get();
    if (index < 0 || index >= state.queue.length || index === state.index) return;
    const removed = state.queue[index];
    set({
      queue: state.queue.filter((_, position) => position !== index),
      originalQueue:
        state.originalQueue && removed && !removed.queued
          ? withoutFirst(state.originalQueue, removed.id)
          : state.originalQueue,
      ...(index < state.index ? { index: state.index - 1 } : {}),
    });
  }),

  clearUpcoming: shared("clearUpcoming", (part: "all" | "queued" | "context" = "all") => {
    const state = get();
    const end = queuedEnd(state.queue, state.index);
    const queue = [
      ...state.queue.slice(0, part === "context" ? end : state.index + 1),
      ...(part === "queued" ? state.queue.slice(end) : []),
    ];
    if (queue.length === state.queue.length) return;
    if (part === "queued") {
      set({ queue });
      return;
    }
    const kept = new Set(contextOnly(queue).map((track) => track.id));
    set({ queue, originalQueue: state.originalQueue?.filter((track) => kept.has(track.id)) ?? null });
  }),

  playFromQueue: shared("playFromQueue", (index: number) => {
    const state = get();
    const track = state.queue[index];
    if (!track) return;
    const again = track.id === currentTrack(state)?.id;
    const end = queuedEnd(state.queue, state.index);
    const before = contextOnly(state.queue.slice(0, index));
    set({
      // When the track belongs to the context, what is queued still comes next.
      ...(index >= state.index && index < end
        ? { index }
        : {
            queue: [
              ...before,
              track,
              ...state.queue.slice(state.index + 1, end),
              ...contextOnly(state.queue.slice(index + 1)),
            ],
            index: before.length,
          }),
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

  updateSource: (trackId, youtubeId, cover = {}) => {
    const state = get();
    const { cover_id: id, cover_color: color = null } = cover;
    function update<T extends Track>(list: T[]): T[] {
      let changed = false;
      const next = list.map((track) => {
        const sameCover = id === undefined || (coverId(track) === id && track.cover_color?.hue === color?.hue);
        const sameSource = track.youtube_id === youtubeId;
        const source = sameSource ? (cover.source_audio ?? track.source_audio) : cover.source_audio;
        if (track.id !== trackId || (sameSource && sameCover && track.source_audio?.flac === source?.flac)) return track;
        changed = true;
        const updated = { ...track, youtube_id: youtubeId, source_audio: source };
        if (id === undefined) return updated;
        return { ...updated, cover_id: id, has_cover: id !== null, cover_color: color };
      });
      return changed ? next : list;
    }
    const queue = update(state.queue);
    const originalQueue = state.originalQueue ? update(state.originalQueue) : null;
    if (queue === state.queue && originalQueue === state.originalQueue) return;
    set({ queue, originalQueue });
  },

  updateLiked: (trackId, liked) => {
    const update = <T extends Track>(list: T[]) => list.map((track) => (track.id === trackId ? { ...track, liked } : track));
    const state = get();
    set({ queue: update(state.queue), originalQueue: state.originalQueue ? update(state.originalQueue) : null });
    if (liked) state.updateKept(trackId);
  },

  updateKept: (trackId) => {
    const isKept = (track: Track) => track.id === trackId && track.temporary === true;
    const state = get();
    if (!state.queue.some(isKept)) return;
    const update = <T extends Track>(list: T[]) => list.map((track) => (isKept(track) ? { ...track, temporary: false } : track));
    set({ queue: update(state.queue), originalQueue: state.originalQueue ? update(state.originalQueue) : null });
  },

  play: shared("play", () => {
    if (currentTrack(get())) set({ isPlaying: true });
  }),

  pause: shared("pause", () => set({ isPlaying: false })),

  toggle: shared("toggle", () => {
    const state = get();
    if (!currentTrack(state)) return;
    set({ isPlaying: !state.isPlaying });
  }),

  next: shared("next", () => {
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
      ...beginAgain(state, next),
      positionMs: 0,
      durationMs: 0,
      waitingForNetwork: false,
      ...(state.queue[next]?.id === currentTrack(state)?.id ? { seekRequest: 0 } : {}),
    });
  }),

  previous: shared("previous", () => {
    const state = get();
    if (state.positionMs > 3000) {
      set({ positionMs: 0, seekRequest: 0 });
      return;
    }
    const previous = previousPlayable(state);
    if (previous !== null) {
      set({ index: previous, positionMs: 0, durationMs: 0, waitingForNetwork: false });
      return;
    }
    set({ positionMs: 0, seekRequest: 0 });
  }),

  previousTrack: shared("previousTrack", () => {
    const previous = previousPlayable(get());
    if (previous !== null) set({ index: previous, positionMs: 0, durationMs: 0, waitingForNetwork: false });
  }),

  ended: () =>
    automatically(
      shared("ended", () => {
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
        set({ ...beginAgain(state, next), positionMs: 0, durationMs: 0, waitingForNetwork: false });
      }),
    ),

  seek: shared("seek", (ms: number) => {
    const value = Math.max(0, ms);
    set({ seekRequest: value, positionMs: value });
  }),

  setVolume: (volume) => set({ volume: Math.min(1, Math.max(0, volume)) }),
  setPosition: (ms) => set({ positionMs: ms }),
  setDuration: (ms) => set({ durationMs: ms }),
  consumeSeek: () => set({ seekRequest: null }),
}));

/**
 * "Play" of a whole list: from its beginning, or with shuffle from any track. The track is chosen here and not in
 * `playContext`, which may run again on a newer session and must not change to another track then.
 */
export function playAll(tracks: Track[], context: PlayerContext): void {
  const { shuffle, role, playContext } = usePlayer.getState();
  const positions = [...tracks.keys()].filter((position) => isPlayable(tracks[position] as Track));
  const random = shuffle && role !== "party" ? positions[Math.floor(Math.random() * positions.length)] : undefined;
  playContext(tracks, random ?? 0, context);
}

function withoutFirst(tracks: Track[], id: number): Track[] {
  const at = tracks.findIndex((track) => track.id === id);
  return tracks.filter((_, position) => position !== at);
}

export function currentTrack(state: Pick<PlayerStoreState, "queue" | "index">): QueueTrack | null {
  if (state.index < 0) return null;
  return state.queue[state.index] ?? null;
}

/** Whether the sound comes from this page, alone or together with others. */
export function makesSound({ role, speaking }: Pick<PlayerStoreState, "role" | "speaking">): boolean {
  return role === "local" || (role === "party" && speaking);
}

export function resetPlayer(): void {
  usePlayer.setState(initialState);
}
