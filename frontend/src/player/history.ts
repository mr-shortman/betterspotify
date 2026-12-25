/** Play history: count listened time while playing and post a play once per play. */
import { useEffect } from "react";
import { useConnection } from "../lib/connection";
import { sendPlay, sendWaitingPlays } from "./playOutbox";
import type { PlayerContext } from "../lib/types";
import { currentTrack, usePlayer } from "./store";

/** A play to post once it reached the threshold: `POST /api/history`. */
export type Play = {
  track_id: number;
  played_ms: number;
};

/** The home page groups the plays by it; null for what the user queued. */
export type PlaySource = PlayerContext | null;

/** A play counts at 30 s or 50 % of the track, whichever comes first. */
export const MIN_PLAY_MS = 30000;

/** Only real playback counts: a timeupdate step above this is a seek. */
const MAX_STEP_MS = 2000;

/**
 * Counts listened time per play. Pure: no timers, no network. Feed it the current position while
 * playing; it returns the play to post once the threshold is reached.
 */
export class PlayTracker {
  trackId: number | null = null;
  private durationMs = 0;
  private playedMs = 0;
  private lastMs = 0;
  private posted = false;

  /** Start a new play; call on every track change and on a restart of the same track. */
  onTrackStart(trackId: number, durationMs: number): void {
    this.trackId = trackId;
    this.durationMs = durationMs;
    this.playedMs = 0;
    this.lastMs = 0;
    this.posted = false;
  }

  /**
   * The play began on another device and goes on here at `positionMs`. From the threshold on it was
   * already counted there; before it, the time heard there counts here.
   */
  onTakeover(trackId: number, durationMs: number, positionMs: number): void {
    this.onTrackStart(trackId, durationMs);
    this.lastMs = positionMs;
    this.playedMs = positionMs;
    this.posted = positionMs >= this.threshold();
  }

  /** Feed the current position while playing; returns the play to post once, or null. */
  onTime(ms: number): Play | null {
    if (this.trackId === null || this.posted) return null;
    const step = ms - this.lastMs;
    this.lastMs = ms;
    // Seeks (jumps and backwards steps) do not count.
    if (step > 0 && step <= MAX_STEP_MS) this.playedMs += step;
    if (this.playedMs < this.threshold()) return null;
    this.posted = true;
    return { track_id: this.trackId, played_ms: Math.round(this.playedMs) };
  }

  private threshold(): number {
    if (this.durationMs > 0) return Math.min(MIN_PLAY_MS, Math.floor(this.durationMs / 2));
    return MIN_PLAY_MS;
  }
}

export function usePlayHistory(userId: number | null): void {
  const online = useConnection((state) => state.online);
  useEffect(() => {
    if (online && userId !== null) void sendWaitingPlays(userId);
  }, [online, userId]);

  useEffect(() => {
    if (userId === null) return;
    const tracker = new PlayTracker();
    return usePlayer.subscribe((state, prev) => {
      const track = currentTrack(state);
      if (track === null) {
        tracker.trackId = null;
        return;
      }
      // The server counts the plays of a party.
      if (state.role !== "local") {
        tracker.trackId = null;
        return;
      }
      const durationMs = track.duration_s !== null ? track.duration_s * 1000 : 0;
      if (prev.role === "remote" && currentTrack(prev)?.id === track.id) {
        tracker.onTakeover(track.id, durationMs, state.positionMs);
        return;
      }
      if (tracker.trackId !== track.id) {
        tracker.onTrackStart(track.id, durationMs);
      } else if (state.positionMs === 0 && prev.positionMs > MAX_STEP_MS) {
        // The track restarted from the beginning (repeat one, previous): a new play.
        tracker.onTrackStart(track.id, durationMs);
      }
      if (!state.isPlaying) return;
      const play = tracker.onTime(state.positionMs);
      if (play !== null) void sendPlay(userId, play, track.queued ? null : state.context);
    });
  }, [userId]);
}