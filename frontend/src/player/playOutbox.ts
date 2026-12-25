/**
 * Plays on their way to the server. One that does not arrive waits in localStorage until there is a connection again,
 * with the time it was heard at. The server counts a play with the same time only once, so sending again is safe. The
 * Android app has its own (`PlayOutbox.kt`).
 */
import { ApiError, api } from "../lib/api";
import type { Play, PlaySource } from "./history";

/** Plays stored before 2026-12-25 have no context. */
type StoredPlay = Play & { played_at: string; context?: PlaySource };

/** As in `api/history.py`. */
const MAX_BATCH = 500;
/** Weeks of music without a connection; then the oldest ones go. */
export const MAX_WAITING = 5000;

function keyOf(userId: number): string {
  return `bs.plays.${userId}`;
}

function read(userId: number): StoredPlay[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(keyOf(userId)) ?? "[]");
    return Array.isArray(parsed) ? (parsed as StoredPlay[]) : [];
  } catch {
    return [];
  }
}

function write(userId: number, plays: StoredPlay[]): void {
  try {
    if (plays.length === 0) localStorage.removeItem(keyOf(userId));
    else localStorage.setItem(keyOf(userId), JSON.stringify(plays.slice(-MAX_WAITING)));
  } catch {
    // Storage full or unavailable: these plays are lost.
  }
}

/** The server could not take it now, but will. */
function isTemporary(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status === 0 || error.status === 429 || error.status >= 500;
}

export async function sendPlay(userId: number, play: Play, context: PlaySource): Promise<void> {
  const stored: StoredPlay = { ...play, played_at: new Date().toISOString(), context };
  try {
    await api.post("/api/history", stored);
  } catch (error) {
    if (isTemporary(error)) write(userId, [...read(userId), stored]);
  }
}

const sending = new Set<number>();

/** Send what waits; what does not arrive goes on waiting. */
export async function sendWaitingPlays(userId: number): Promise<void> {
  if (sending.has(userId)) return;
  sending.add(userId);
  try {
    for (;;) {
      const plays = read(userId).slice(0, MAX_BATCH);
      if (plays.length === 0) return;
      try {
        await api.post("/api/history/batch", { plays });
      } catch (error) {
        // Refused for good: it would never get through and block the others.
        if (isTemporary(error) || (error instanceof ApiError && error.status === 401)) return;
      }
      const sent = new Set(plays.map((play) => `${play.track_id}:${play.played_at}`));
      write(
        userId,
        read(userId).filter((play) => !sent.has(`${play.track_id}:${play.played_at}`)),
      );
    }
  } finally {
    sending.delete(userId);
  }
}
