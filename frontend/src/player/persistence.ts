/** Remember playback state (SPEC §5): localStorage on every change, the server every 15 s, newest wins. */
import { useEffect } from "react";
import { api } from "../lib/api";
import type { PlayerState, PlayerStateEnvelope, Track } from "../lib/types";
import { offlineTracks } from "../offline/playable";
import { waitForOffline } from "../offline/sync";
import { currentTrack, usePlayer, type PlayerStoreState } from "./store";

const LOCAL_KEY_PREFIX = "bs.player.";
/** Position is written to localStorage at most every 5 s. */
const POSITION_WRITE_MS = 5000;
/** The server is updated every 15 s while playing (SPEC §5). */
const SERVER_PUSH_MS = 15000;
/** Pause and track change push after 1 s, debounced. */
const EVENT_PUSH_MS = 1000;
/** The `ids` parameter is capped at 1000 (SPEC appendix B). */
const MAX_IDS = 1000;

export interface StoredPlayerState {
  state: PlayerState | null;
  updated_at: string | null;
}

/** Serialize the store to the API `PlayerState` with track ids (SPEC appendix B). */
export function toPlayerState(state: PlayerStoreState): PlayerState {
  return {
    queue: state.queue.map((track) => track.id),
    original_queue: state.originalQueue ? state.originalQueue.map((track) => track.id) : null,
    index: state.index,
    position_ms: state.positionMs,
    context: state.context,
    shuffle: state.shuffle,
    repeat: state.repeat,
    volume: state.volume,
  };
}

/** Pick the newer of the two envelopes; either side may be null. Ties go to the local copy. */
export function chooseNewer(
  local: StoredPlayerState | null,
  server: StoredPlayerState | null,
): StoredPlayerState | null {
  if (local === null) return server;
  if (server === null) return local;
  if (local.updated_at === null) return server;
  if (server.updated_at === null) return local;
  return Date.parse(server.updated_at) > Date.parse(local.updated_at) ? server : local;
}

export function localKey(userId: number): string {
  return `${LOCAL_KEY_PREFIX}${userId}`;
}

export function readLocal(userId: number): StoredPlayerState | null {
  try {
    const raw = localStorage.getItem(localKey(userId));
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as StoredPlayerState;
    if (parsed === null || typeof parsed !== "object") return null;
    if (parsed.state === null || typeof parsed.updated_at !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeLocal(userId: number, envelope: StoredPlayerState): void {
  try {
    localStorage.setItem(localKey(userId), JSON.stringify(envelope));
  } catch {
    // Storage full or unavailable: playback continues without persistence.
  }
}

/** Rebuild the queue from the fetched tracks, drop ids that no longer exist, adjust and clamp the index. */
export function applyRestoredState(state: PlayerState, tracks: Track[]): void {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  const queue = state.queue.filter((id) => byId.has(id)).map((id) => byId.get(id) as Track);
  const originalQueue =
    state.original_queue !== null
      ? state.original_queue.filter((id) => byId.has(id)).map((id) => byId.get(id) as Track)
      : null;
  let index = -1;
  if (state.index >= 0 && state.index < state.queue.length) {
    const currentId = state.queue[state.index];
    const found = currentId === undefined ? -1 : queue.findIndex((track) => track.id === currentId);
    if (found >= 0) {
      index = found;
    } else {
      // The current track is gone: keep the position relative to the remaining tracks.
      const removedBefore = state.queue.slice(0, state.index).filter((id) => !byId.has(id)).length;
      index = Math.min(Math.max(state.index - removedBefore, -1), queue.length - 1);
    }
  }
  usePlayer.setState({
    queue,
    originalQueue,
    index,
    context: state.context,
    isPlaying: false, // playback never starts automatically (SPEC §5)
    positionMs: state.position_ms,
    durationMs: 0,
    volume: state.volume,
    shuffle: state.shuffle,
    repeat: state.repeat,
    seekRequest: null,
  });
}

/**
 * Load the local and the server state once after login and restore the newer one, paused at the
 * saved position. Skipped when the user already plays something in this session.
 */
export async function restorePlayerState(userId: number): Promise<void> {
  if (usePlayer.getState().queue.length > 0) return;
  const local = readLocal(userId);
  let server: StoredPlayerState | null = null;
  try {
    server = await api.get<PlayerStateEnvelope>("/api/player-state");
  } catch {
    server = null; // offline: fall back to the local copy
  }
  const state = chooseNewer(local, server)?.state ?? null;
  if (state === null) return;
  const ids: number[] = [];
  for (const id of [...state.queue, ...(state.original_queue ?? [])]) {
    if (!ids.includes(id)) ids.push(id);
  }
  let tracks: Track[] = [];
  if (ids.length > 0) {
    try {
      const page = await api.get<{ items: Track[]; next_cursor: string | null }>(
        `/api/tracks?ids=${ids.slice(0, MAX_IDS).join(",")}`,
      );
      tracks = page.items;
    } catch {
      await waitForOffline();
      tracks = offlineTracks(ids);
      if (tracks.length === 0) return; // without the tracks there is nothing to restore
    }
  }
  if (usePlayer.getState().queue.length > 0) return; // the user started playing meanwhile
  applyRestoredState(state, tracks);
}

export function usePlayerPersistence(userId: number | null): void {
  useEffect(() => {
    if (userId === null) return;

    void restorePlayerState(userId);

    let lastLocalWrite = 0;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const push = async (): Promise<void> => {
      const state = usePlayer.getState();
      if (state.queue.length === 0) return; // nothing worth persisting
      const updatedAt = new Date().toISOString();
      try {
        // The server keeps the newest state (SPEC §5). If the answer holds a newer state from
        // another device it is deliberately not applied while playing; the next startup picks it
        // up via chooseNewer.
        await api.put("/api/player-state", { state: toPlayerState(state), updated_at: updatedAt });
      } catch {
        // Offline or server error: the local copy stays and the next push retries.
      }
    };

    const schedulePush = (): void => {
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => void push(), EVENT_PUSH_MS);
    };

    const unsubscribe = usePlayer.subscribe((state, prev) => {
      const structural =
        state.queue !== prev.queue ||
        state.originalQueue !== prev.originalQueue ||
        state.index !== prev.index ||
        state.context !== prev.context ||
        state.shuffle !== prev.shuffle ||
        state.repeat !== prev.repeat ||
        state.volume !== prev.volume;
      if (structural) {
        lastLocalWrite = Date.now();
        writeLocal(userId, { state: toPlayerState(state), updated_at: new Date().toISOString() });
      } else if (
        state.positionMs !== prev.positionMs &&
        Date.now() - lastLocalWrite >= POSITION_WRITE_MS
      ) {
        lastLocalWrite = Date.now();
        writeLocal(userId, { state: toPlayerState(state), updated_at: new Date().toISOString() });
      }
      if (prev.isPlaying && !state.isPlaying) schedulePush(); // pause
      if (currentTrack(state)?.id !== currentTrack(prev)?.id) schedulePush(); // track change
    });

    const interval = setInterval(() => {
      if (usePlayer.getState().isPlaying) void push();
    }, SERVER_PUSH_MS);

    // A page reload destroys the audio element; flush the exact position past the 5 s throttle.
    const flushLocal = (): void => {
      const state = usePlayer.getState();
      if (state.queue.length === 0) return; // nothing worth persisting
      lastLocalWrite = Date.now();
      writeLocal(userId, { state: toPlayerState(state), updated_at: new Date().toISOString() });
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === "hidden") flushLocal();
    };
    window.addEventListener("pagehide", flushLocal);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      unsubscribe();
      clearInterval(interval);
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      window.removeEventListener("pagehide", flushLocal);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [userId]);
}