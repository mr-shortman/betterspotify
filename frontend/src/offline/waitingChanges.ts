/**
 * The changes of this device that the server does not know yet (`changes.ts`), and the ids it gave to playlists that
 * were made here. In localStorage, per user, like the plays in `player/playOutbox.ts`.
 */
import { create } from "zustand";
import type { PlayerContext } from "../lib/types";
import { withChange, withChanges, type Change } from "./changes";

/** The last ids, for pages and buttons that still have the one of this device. */
const MAX_IDS = 100;

interface Stored {
  waiting: Change[];
  /** The id on the server by the negative one of this device. */
  ids: Record<string, number>;
}

interface WaitingState extends Stored {
  userId: number | null;
}

const EMPTY: Stored = { waiting: [], ids: {} };

export const useWaiting = create<WaitingState>()(() => ({ userId: null, ...EMPTY }));

function keyOf(userId: number): string {
  return `bs.changes.${userId}`;
}

function read(userId: number): Stored {
  try {
    const parsed = JSON.parse(localStorage.getItem(keyOf(userId)) ?? "null") as Partial<Stored> | null;
    return { waiting: Array.isArray(parsed?.waiting) ? parsed.waiting : [], ids: parsed?.ids ?? {} };
  } catch {
    return EMPTY;
  }
}

/** Another tab may have changed it, so every change begins with what is stored. */
function update(edit: (stored: Stored) => Stored): void {
  const { userId, waiting, ids } = useWaiting.getState();
  if (userId === null) return;
  const next = edit(storageWorks ? read(userId) : { waiting, ids });
  useWaiting.setState(next);
  try {
    if (next.waiting.length === 0 && Object.keys(next.ids).length === 0) localStorage.removeItem(keyOf(userId));
    else localStorage.setItem(keyOf(userId), JSON.stringify(next));
  } catch {
    // Full or not allowed: only until the page closes.
    storageWorks = false;
  }
}

let storageWorks = true;

export function openWaiting(userId: number | null): void {
  storageWorks = true;
  useWaiting.setState({ userId, ...(userId === null ? EMPTY : read(userId)) });
}

/** The change that is on its way to the server right now. */
let underway: string | null = null;

export function setUnderway(uid: string | null): void {
  underway = uid;
}

export function addWaiting(change: Change): void {
  update(({ waiting, ids }) => {
    const first = waiting[0];
    // The server may be making the playlist at this moment, so it has to hear that it is not wanted any more.
    const beingMade = first?.type === "create" && first.uid === underway;
    if (beingMade && change.type === "delete" && change.playlist_id === first.playlist_id) {
      return { waiting: [first, ...withChange(waiting.slice(1), change)], ids };
    }
    return { waiting: withChange(waiting, change), ids };
  });
}

export function removeWaiting(uid: string): void {
  update(({ waiting, ids }) => ({ waiting: waiting.filter((change) => change.uid !== uid), ids }));
}

/** The server made the playlist: everything else that waits for it means the new id. */
export function playlistMade(uid: string, localId: number, id: number): void {
  update(({ waiting, ids }) => ({
    waiting: waiting
      .filter((change) => change.uid !== uid)
      .map((change) => (change.type !== "like" && change.playlist_id === localId ? { ...change, playlist_id: id } : change)),
    ids: Object.fromEntries([...Object.entries(ids), [String(localId), id]].slice(-MAX_IDS)) as Record<string, number>,
  }));
}

/** The id the server knows, or the one of this device while it has none. */
export function realPlaylistId(id: number): number {
  return id < 0 ? (useWaiting.getState().ids[String(id)] ?? id) : id;
}

/** What plays from a playlist remembers it, on the server as well. So one that the server does not know is none. */
export function playlistContext(playlistId: number): PlayerContext {
  const id = realPlaylistId(playlistId);
  return id < 0 ? { type: null, id: null } : { type: "playlist", id };
}

export function realPath(path: string): string {
  return path.replace(/^\/api\/playlists\/(-\d+)/, (_, id: string) => `/api/playlists/${realPlaylistId(Number(id))}`);
}

/** The server cannot answer: it does not know the playlist yet. */
export function isLocalPath(path: string): boolean {
  return path.startsWith("/api/playlists/-");
}

/** What the server or the downloads answered, with the changes it does not know yet. */
export function withWaiting<T>(path: string, answer: T): T {
  return withChanges(path, answer, useWaiting.getState().waiting) as T;
}
