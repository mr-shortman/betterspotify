/** Copy of the session in localStorage for starts without a connection. */
import { useEffect } from "react";
import { api } from "../lib/api";
import { writeDeviceVolume } from "../lib/device";
import type { PlayerState, Track } from "../lib/types";
import { offlineTracks } from "../offline/playable";
import { waitForOffline } from "../offline/store";
import { queuedPositions, withQueued, type QueueTrack } from "./queue";
import { usePlayer, type PlayerStoreState } from "./store";

const LOCAL_KEY_PREFIX = "bs.player.";
/** Position is written to localStorage at most every 5 s. */
const POSITION_WRITE_MS = 5000;
/** The `ids` parameter is capped at 1000. */
const MAX_IDS = 1000;

export interface StoredPlayerState {
  state: PlayerState | null;
  updated_at: string | null;
  /** The server's revision this device saw last. */
  revision?: number | null;
  /** Changed since then without the server. */
  changed_offline?: boolean;
}

type SyncMeta = { revision: number | null; changed_offline: boolean };
let meta: SyncMeta = { revision: null, changed_offline: false };

/** Serialize the store to the stored `PlayerState` with track ids. */
export function toPlayerState(state: PlayerStoreState): PlayerState {
  return {
    queue: state.queue.map((track) => track.id),
    original_queue: state.originalQueue ? state.originalQueue.map((track) => track.id) : null,
    queued: queuedPositions(state.queue),
    index: state.index,
    position_ms: state.positionMs,
    context: state.context,
    shuffle: state.shuffle,
    smart_shuffle: state.smartShuffle,
    repeat: state.repeat,
    volume: state.volume,
  };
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

function writeStore(userId: number): void {
  const state = usePlayer.getState();
  if (state.role === "party") return; // the queue of the party is not the own one
  writeLocal(userId, { state: toPlayerState(state), updated_at: new Date().toISOString(), ...meta });
}

/** Remember which revision the local copy belongs to. */
export function updateLocalMeta(userId: number, next: SyncMeta): void {
  if (meta.revision === next.revision && meta.changed_offline === next.changed_offline) return;
  meta = next;
  if (usePlayer.getState().queue.length > 0) writeStore(userId);
}

/** Rebuild the queue from the fetched tracks, drop ids that no longer exist, adjust and clamp the index. */
export function applyRestoredState(state: PlayerState, tracks: Track[]): void {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  const queued = new Set(state.queued);
  const queue = state.queue.flatMap((id, position): QueueTrack[] => {
    const track = byId.get(id);
    return track ? [withQueued(track, queued.has(position))] : [];
  });
  const originalQueue =
    state.original_queue !== null
      ? state.original_queue.filter((id) => byId.has(id)).map((id) => byId.get(id) as Track)
      : null;
  let index = -1;
  if (state.index >= 0 && state.index < state.queue.length) {
    // When the current track is gone the one after it takes its place.
    const removedBefore = state.queue.slice(0, state.index).filter((id) => !byId.has(id)).length;
    index = Math.min(state.index - removedBefore, queue.length - 1);
  }
  usePlayer.setState({
    queue,
    originalQueue,
    index,
    context: state.context,
    isPlaying: false, // playback never starts automatically
    positionMs: state.position_ms,
    durationMs: 0,
    volume: state.volume,
    shuffle: state.shuffle,
    smartShuffle: state.smart_shuffle ?? false,
    repeat: state.repeat,
    seekRequest: null,
  });
}

/**
 * Restore the local copy, paused at the saved position; without a connection only with the downloaded
 * tracks. Skipped when the user already plays something in this session.
 */
export async function restorePlayerState(userId: number): Promise<void> {
  if (usePlayer.getState().queue.length > 0) return;
  const state = readLocal(userId)?.state ?? null;
  if (state === null) return;
  const ids = [...new Set([...state.queue, ...(state.original_queue ?? [])])];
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
    let lastLocalWrite = 0;

    const unsubscribe = usePlayer.subscribe((state, prev) => {
      if (state.volume !== prev.volume) writeDeviceVolume(state.volume);
      if (state.queue.length === 0) return; // nothing worth persisting
      const structural =
        state.queue !== prev.queue ||
        state.originalQueue !== prev.originalQueue ||
        state.index !== prev.index ||
        state.context !== prev.context ||
        state.shuffle !== prev.shuffle ||
        state.smartShuffle !== prev.smartShuffle ||
        state.repeat !== prev.repeat ||
        state.volume !== prev.volume;
      if (
        structural ||
        (state.positionMs !== prev.positionMs && Date.now() - lastLocalWrite >= POSITION_WRITE_MS)
      ) {
        lastLocalWrite = Date.now();
        writeStore(userId);
      }
    });

    // A page reload destroys the audio element; flush the exact position past the 5 s throttle.
    const flushLocal = (): void => {
      if (usePlayer.getState().queue.length === 0) return; // nothing worth persisting
      lastLocalWrite = Date.now();
      writeStore(userId);
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === "hidden") flushLocal();
    };
    window.addEventListener("pagehide", flushLocal);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", flushLocal);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [userId]);
}
