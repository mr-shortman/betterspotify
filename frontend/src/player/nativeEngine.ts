/**
 * Takes the place of `AudioEngine` in the Android app: Media3 plays, this class only keeps the store and the
 * app's player the same. The app gets the whole queue and changes tracks by itself, so both sides can change something
 * at the same time. Every message to the app has a number; events that do not know the last one yet are dropped, because
 * the app answers every message.
 */
import { nativeApp, toAppTrack, type AppEvents, type AppPlayerState, type NativeApp, type TakeBack } from "../native/app";
import type { RepeatMode, Track } from "../lib/types";
import { useCrossfade } from "./crossfade";
import { useNormalization } from "./normalization";
import { playerSync } from "./session";
import { automatically, currentTrack, usePlayer, type FollowChange, type PlayerStoreState } from "./store";

/** After a start or in the foreground again, the position of the server is this much off without meaning a jump. */
const TOLERANCE_MS = 3000;

type Shown = Pick<AppPlayerState, "index" | "trackId" | "playing" | "positionMs">;

const NOTHING: Shown = { index: -1, trackId: null, playing: false, positionMs: 0 };

/** Likes and other changes of the library make new objects; the app only cares about what it shows and plays. */
function sameForApp(a: Track[], b: Track[]): boolean {
  if (a === b) return true;
  return (
    a.length === b.length &&
    a.every((track, position) => {
      const other = b[position]!;
      return (
        track === other ||
        (track.id === other.id &&
          track.youtube_id === other.youtube_id &&
          track.title === other.title &&
          track.artist.name === other.artist.name &&
          track.album?.title === other.album?.title &&
          track.status === other.status)
      );
    })
  );
}

export class NativeEngine {
  private seq = 0;
  private attached = false;
  /** Set while an event of the app is written to the store. */
  private busy = false;
  /** Until the first session after a start or a pause of this page. */
  private settling = true;
  private shown: Shown = NOTHING;
  private sentQueue: Track[] | null = null;
  private sent: { repeat: RepeatMode; volume: number; normalize: boolean; crossfadeMs: number } | null = null;
  private released = false;
  private remoteTrackId: number | null = null;
  private cleanups: Array<() => unknown> = [];

  constructor(private readonly app: NativeApp) {}

  start(): void {
    if (this.cleanups.length > 0) return;
    this.cleanups = [
      usePlayer.subscribe((state) => this.sync(state)),
      useNormalization.subscribe(() => this.sync(usePlayer.getState())),
      useCrossfade.subscribe(() => this.sync(usePlayer.getState())),
      this.app.on("welcome", (event) => this.begin(event)),
      this.app.on("resume", (event) => void this.resume(event)),
      this.app.on("suspend", () => this.suspend()),
      this.app.on("player", (event) => this.onPlayer(event)),
      this.app.on("tick", (event) => this.onTick(event)),
    ];
    if (this.app.welcome !== null) this.begin(this.app.welcome);
  }

  /** The user logged out. */
  stop(): void {
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    if (this.attached) this.release();
    this.attached = false;
  }

  /** The app may be playing already: the page was closed or had to load again. */
  private begin(event: TakeBack): void {
    this.shown = event;
    this.sentQueue = null;
    this.settling = true;
    this.attached = true;
    if (event.trackId !== null) usePlayer.setState({ volume: event.volume });
    this.sync(usePlayer.getState());
  }

  private suspend(): void {
    this.attached = false;
    this.app.send({ type: "handover", session: playerSync.suspend() });
  }

  private async resume(event: TakeBack): Promise<void> {
    this.shown = event;
    this.settling = true;
    playerSync.wake(event.unsent);
    const state = usePlayer.getState();
    if (event.trackId === null) {
      // The app let go after a long pause; the next "play" sends the queue again.
      this.sentQueue = null;
      if (state.role === "local" && state.isPlaying) usePlayer.setState({ isPlaying: false });
      this.attached = true;
      await playerSync.load();
    } else if (state.role === "local" && state.queue[event.index]?.id === event.trackId) {
      this.sentQueue = state.queue;
      const { index, playing: isPlaying, positionMs, durationMs, waiting: waitingForNetwork, volume } = event;
      if (event.unsent) state.follow({ index, isPlaying, positionMs });
      else usePlayer.setState({ index });
      usePlayer.setState({ isPlaying, positionMs, durationMs, waitingForNetwork, volume });
      this.attached = true;
      await playerSync.load();
    } else {
      // Another device changed the queue meanwhile: first find out what the app plays.
      this.sentQueue = null;
      usePlayer.setState({ volume: event.volume });
      await playerSync.load();
      if (this.app.suspended) return;
      this.attached = true;
      this.sync(usePlayer.getState());
    }
    this.settling = false;
  }

  // --- to the app -----------------------------------------------------------------------------------------

  private sync(state: PlayerStoreState): void {
    if (!this.attached || this.busy) return;
    const track = currentTrack(state);
    if (state.role === "remote") {
      this.remoteTrackId = track?.id ?? null;
      if (!this.released) this.release();
      if (state.seekRequest !== null) usePlayer.getState().consumeSeek();
      return;
    }
    if (track === null) {
      // At the start the queue is only not there yet.
      if (this.sentQueue !== null && !this.released) this.release();
      return;
    }
    if (this.settling && this.sentQueue === null && !playerSync.synced && !state.isPlaying && this.adopt(state)) return;

    const queue = this.sentQueue === null || !sameForApp(this.sentQueue, state.queue) ? state.queue : null;
    this.sentQueue = state.queue;
    const entered = track.id !== this.shown.trackId || (queue === null && state.index !== this.shown.index);
    let positionMs = state.seekRequest ?? (entered ? state.positionMs : null);
    if (this.settling && !entered && positionMs !== null && Math.abs(positionMs - this.shown.positionMs) < TOLERANCE_MS) {
      positionMs = null;
    }
    const settings = {
      repeat: state.repeat,
      volume: state.volume,
      normalize: useNormalization.getState().enabled,
      crossfadeMs: useCrossfade.getState().seconds * 1000,
    };
    const { sent } = this;
    const changed =
      queue !== null ||
      entered ||
      positionMs !== null ||
      state.isPlaying !== this.shown.playing ||
      state.index !== this.shown.index ||
      sent?.repeat !== settings.repeat ||
      sent.volume !== settings.volume ||
      sent.normalize !== settings.normalize ||
      sent.crossfadeMs !== settings.crossfadeMs;
    if (changed) {
      this.seq += 1;
      this.app.send({
        type: "player",
        seq: this.seq,
        ...(queue !== null ? { queue: queue.map(toAppTrack) } : {}),
        index: state.index,
        playing: state.isPlaying,
        ...(positionMs !== null ? { positionMs: Math.round(positionMs) } : {}),
        ...settings,
        // The play began on another device, which may have counted it already.
        takeover: this.remoteTrackId === track.id,
      });
      if (queue !== null) this.settling = false;
      this.sent = settings;
      this.shown = {
        index: state.index,
        trackId: track.id,
        playing: state.isPlaying,
        positionMs: positionMs ?? this.shown.positionMs,
      };
    }
    this.released = false;
    this.remoteTrackId = null;
    if (state.seekRequest !== null) usePlayer.getState().consumeSeek();
  }

  private release(): void {
    this.seq += 1;
    this.released = true;
    this.shown = NOTHING;
    this.sentQueue = null;
    this.sent = null;
    this.app.send({ type: "release", seq: this.seq });
  }

  /** Started without a connection while the app plays: the stored queue is right, the stored position is old. */
  private adopt(state: PlayerStoreState): boolean {
    const { trackId, playing: isPlaying, positionMs } = this.shown;
    if (trackId === null) return false;
    const index =
      state.queue[this.shown.index]?.id === trackId
        ? this.shown.index
        : state.queue.findIndex((track) => track.id === trackId);
    if (index < 0) return false;
    this.settling = false;
    this.sentQueue = [];
    usePlayer.getState().follow({ index, isPlaying, positionMs });
    return true;
  }

  // --- from the app ---------------------------------------------------------------------------------------

  private isOld(event: { ack: number }): boolean {
    return !this.attached || event.ack !== this.seq || usePlayer.getState().role === "remote";
  }

  private onPlayer(event: AppEvents["player"]): void {
    if (this.isOld(event) || event.trackId === null) return;
    const state = usePlayer.getState();
    if (state.queue[event.index]?.id !== event.trackId) return;
    this.shown = event;
    this.busy = true;
    try {
      const change: FollowChange = {};
      if (state.index !== event.index) change.index = event.index;
      if (state.isPlaying !== event.playing) change.isPlaying = event.playing;
      if (change.index !== undefined || (event.jumped && event.cause !== "page")) change.positionMs = event.positionMs;
      else if (event.cause !== "page") state.setPosition(event.positionMs);
      if (Object.keys(change).length > 0) {
        const follow = () => usePlayer.getState().follow(change, event.cause === "auto");
        if (event.cause === "auto") automatically(follow);
        else follow();
      }
      if (event.durationMs > 0) state.setDuration(event.durationMs);
      if (state.waitingForNetwork !== event.waiting) usePlayer.setState({ waitingForNetwork: event.waiting });
      if (event.failed) {
        usePlayer.setState({ notice: { code: "tracks_failed", name: null, key: `failed:${performance.now()}` } });
      }
    } finally {
      this.busy = false;
    }
    // The queue went round and lost what the user had queued.
    if (usePlayer.getState().queue !== state.queue) this.sync(usePlayer.getState());
  }

  private onTick(event: AppEvents["tick"]): void {
    if (this.isOld(event) || event.trackId !== this.shown.trackId) return;
    const state = usePlayer.getState();
    if (!state.isPlaying) return;
    this.shown = { ...this.shown, positionMs: event.positionMs };
    state.setPosition(event.positionMs);
    if (event.durationMs > 0 && event.durationMs !== state.durationMs) state.setDuration(event.durationMs);
  }
}

export function createNativeEngine(): NativeEngine | null {
  return nativeApp === null ? null : new NativeEngine(nativeApp);
}
