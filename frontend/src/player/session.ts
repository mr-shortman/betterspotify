/**
 * Connection between the player store and the session on the server. The store runs every action
 * at once on its own copy; this module sends what changed, one request at a time, and applies what other
 * devices did. `role` in the store says whether this page makes the sound.
 */
import { useEffect } from "react";
import { api, ApiError } from "../lib/api";
import { checkConnection, useConnection } from "../lib/connection";
import { clientId, readDeviceVolume, supportsVolume } from "../lib/device";
import { nativeApp, type Handover } from "../native/app";
import type {
  AliveAnswer,
  PlayerChanges,
  PlayerQueue,
  PlayerSession,
  Target,
  Track,
} from "../lib/types";
import { queuedPositions, withQueued, type QueueTrack } from "./queue";
import { readLocal, restorePlayerState, updateLocalMeta } from "./persistence";
import {
  currentTrack,
  setActionRecorder,
  usePlayer,
  type PlayerStoreState,
  type SessionAction,
} from "./store";

/** The active client reports this often while playing. */
export const REPORT_MS = 10_000;
/** At most 5 volume changes per second. */
const VOLUME_MS = 200;
/** The slider ignores answers from the server this long after the user moved it. */
const VOLUME_ECHO_MS = 1000;
const RETRY_MS = 5000;
/** The event stream brings the session at the start; after this time it is loaded instead. */
const SYNC_WAIT_MS = 2000;
/** Smaller differences are not worth an audible jump. */
const MIN_JUMP_MS = 400;

/** What the server knows; a missing field is unknown and therefore always sent. */
interface Base {
  epoch: string | null;
  seq: number;
  revision: number;
  positionRevision: number;
  queueRevision: number | null;
  queue?: number[];
  originalQueue?: number[] | null;
  queued?: number[];
  index?: number;
  context?: PlayerStoreState["context"];
  shuffle?: boolean;
  repeat?: PlayerStoreState["repeat"];
  isPlaying?: boolean;
}

/**
 * - `starting`: the session was not loaded yet; actions wait for it.
 * - `synced`: every action is sent.
 * - `offline`: contact was lost; the store goes its own way until the next `PlayerSession` arrives.
 */
type Phase = "starting" | "synced" | "offline";

function ids(tracks: Track[]): number[] {
  return tracks.map((track) => track.id);
}

function sameIds(a: number[] | null | undefined, b: number[] | null): boolean {
  if (a === undefined) return false;
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((id, position) => id === b[position]);
}

function baseOf(state: PlayerStoreState, session: PlayerSession): Base {
  return {
    epoch: session.epoch,
    seq: session.seq,
    revision: session.revision,
    positionRevision: session.position_revision,
    queueRevision: session.queue_revision,
    queue: ids(state.queue),
    originalQueue: state.originalQueue ? ids(state.originalQueue) : null,
    queued: queuedPositions(state.queue),
    index: state.index,
    context: state.context,
    shuffle: state.shuffle,
    repeat: state.repeat,
    isPlaying: state.isPlaying,
  };
}

function changesSince(base: Base, state: PlayerStoreState, positionMs: number | null): PlayerChanges {
  const changes: PlayerChanges = {};
  const queue = ids(state.queue);
  const originalQueue = state.originalQueue ? ids(state.originalQueue) : null;
  const queued = queuedPositions(state.queue);
  if (!sameIds(base.queue, queue) || !sameIds(base.queued, queued)) {
    changes.queue = queue;
    changes.queued = queued;
    changes.index = state.index;
  }
  if (!sameIds(base.originalQueue, originalQueue)) changes.original_queue = originalQueue;
  if (base.index !== state.index) changes.index = state.index;
  if (base.context?.type !== state.context.type || base.context?.id !== state.context.id) {
    changes.context = state.context;
  }
  if (base.shuffle !== state.shuffle) changes.shuffle = state.shuffle;
  if (base.repeat !== state.repeat) changes.repeat = state.repeat;
  if (base.isPlaying !== state.isPlaying) changes.is_playing = state.isPlaying;
  if (positionMs !== null) changes.position_ms = Math.round(positionMs);
  return changes;
}

/** Stands in for a track the server no longer knows, so that queue and index still match. */
function placeholder(id: number): Track {
  return {
    id,
    youtube_id: "",
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: "–",
    artist: { id: 0, name: "–" },
    album: null,
    year: null,
    duration_s: null,
    status: "failed",
    error_code: null,
    error: null,
    has_cover: false,
    cover_color: null,
    gain_db: null,
    added_by: null,
    added_at: "",
    liked: false,
    can_delete: false,
    can_make_private: false,
  };
}

function errorCode(error: unknown): string | null {
  return error instanceof ApiError ? error.code : null;
}

export class PlayerSync {
  private userId: number | null = null;
  private phase: Phase = "starting";
  private base: Base | null = null;
  private activeIsMe = false;
  private pending: SessionAction[] = [];
  /** A pending action moved the position on purpose. */
  private positionSet = false;
  private dirty = false;
  private incoming: PlayerSession | null = null;
  private needsLoad = false;
  private pumping = false;
  private transferring = false;
  /** The Android app holds the session while this page sleeps. */
  private suspended = false;
  /** The page shows a party; the own session waits. */
  private held = false;
  /** The offline mode is about to begin: what the server says from now on is too late. */
  private parting = false;
  private reporting = false;
  private reportAgain = false;
  private lastActionAt = performance.now();
  private anchor = { positionMs: 0, at: 0 };
  private volumeSetAt = -Infinity;
  private volumeTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeKey: string | null = null;
  /** Sessions up to this revision do not know yet that the browser refused to play. */
  private blockedRevision = -1;
  /** The newest state that arrived, applied or not. */
  private epoch: string | null = null;
  private seq = -1;
  private pastEpochs = new Set<string>();
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanups: Array<() => void> = [];

  constructor(readonly clientId: string) {}

  /** With `streamed` the event stream delivers the first session. */
  start(userId: number, streamed = false): void {
    this.stop();
    this.suspended = nativeApp?.suspended ?? false;
    this.userId = userId;
    this.phase = "starting";
    if (streamed && useConnection.getState().online) this.syncTimer = setTimeout(() => this.load(), SYNC_WAIT_MS);
    else this.needsLoad = true;
    const local = readLocal(userId);
    updateLocalMeta(userId, {
      revision: local?.revision ?? null,
      changed_offline: local?.changed_offline ?? false,
    });
    const volume = readDeviceVolume() ?? local?.state?.volume;
    if (volume !== undefined) usePlayer.setState({ volume });
    setActionRecorder((action) => this.record(action));
    const reports = setInterval(() => {
      if (this.activeIsMe && usePlayer.getState().isPlaying) void this.report();
    }, REPORT_MS);
    const ticker = setInterval(() => this.tick(), 1000);
    const unsubscribe = useConnection.subscribe((state, previous) => {
      if (previous.online && !state.online) {
        this.parting = false;
        // Still waiting for the first session: loading it fails and falls back to the local copy.
        if (this.syncTimer !== null || this.phase === "starting") void this.load();
        else this.goOffline();
      }
      if (!previous.online && state.online) this.load();
    });
    this.cleanups = [
      () => clearInterval(reports),
      () => clearInterval(ticker),
      unsubscribe,
      () => setActionRecorder(null),
    ];
    void this.pump();
  }

  stop(): void {
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    if (this.volumeTimer !== null) clearTimeout(this.volumeTimer);
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.volumeTimer = null;
    this.retryTimer = null;
    this.stopWaiting();
    this.userId = null;
    if (usePlayer.getState().role === "remote") usePlayer.setState({ role: "local", isPlaying: false });
    usePlayer.setState({ target: null, pendingTarget: null });
    this.epoch = null;
    this.seq = -1;
    this.pastEpochs.clear();
    this.base = null;
    this.activeIsMe = false;
    this.pending = [];
    this.positionSet = false;
    this.dirty = false;
    this.parting = false;
    this.incoming = null;
    this.needsLoad = false;
    this.noticeKey = null;
    this.blockedRevision = -1;
  }

  /** Whether this page is the active device of the session. */
  get active(): boolean {
    return this.activeIsMe;
  }

  /** Get the session again, for example after the page came back from the back/forward cache. */
  load(): Promise<void> {
    if (this.userId === null) return Promise.resolve();
    this.stopWaiting();
    this.needsLoad = true;
    return this.pump();
  }

  /** Whether the store shows what the server knows, apart from actions on their way. */
  get synced(): boolean {
    return this.phase === "synced";
  }

  /**
   * The page goes to sleep and the app holds the session with the same client id. What has not been sent yet is up to
   * the app as well: it plays the result.
   */
  suspend(): Handover {
    this.suspended = true;
    const { queue, originalQueue, context, shuffle } = usePlayer.getState();
    const clean = this.phase === "synced" && this.pending.length === 0 && !this.pumping && !this.transferring;
    return {
      revision: this.base?.revision ?? -1,
      positionRevision: this.base?.positionRevision ?? -1,
      queueRevision: this.base?.queueRevision ?? null,
      originalQueue: originalQueue ? ids(originalQueue) : null,
      queued: queuedPositions(queue),
      context,
      shuffle,
      clean,
      actionAgeMs: Math.max(0, Math.round(performance.now() - this.lastActionAt)),
    };
  }

  /** The page is in charge again; `load` has to follow. With `unsent` the server does not know what the app did. */
  wake(unsent: boolean): void {
    this.suspended = false;
    this.pending = [];
    this.positionSet = false;
    this.incoming = null;
    if (unsent) this.goOffline();
    else if (this.dirty) this.setDirty(false);
  }

  /** A party begins or ends for this page (`party/sync.ts`). Afterwards the own session is loaded again. */
  hold(held: boolean): void {
    if (this.held === held) return;
    this.held = held;
    this.pending = [];
    this.positionSet = false;
    this.incoming = null;
    this.activeIsMe = false;
    if (held || this.userId === null) return;
    usePlayer.setState({ queue: [], originalQueue: null, index: -1, isPlaying: false, positionMs: 0, durationMs: 0 });
    usePlayer.setState({ role: "local", target: null, pendingTarget: null });
    this.base = null;
    this.phase = "starting";
    void this.load();
  }

  private get resting(): boolean {
    return this.suspended || this.held || this.parting;
  }

  private stopWaiting(): void {
    if (this.syncTimer !== null) clearTimeout(this.syncTimer);
    this.syncTimer = null;
  }

  /** Remember the newest state; false for one that something newer has overtaken. */
  private note(session: PlayerSession): boolean {
    if (session.epoch !== this.epoch) {
      if (this.pastEpochs.has(session.epoch)) return false;
      if (this.epoch !== null) this.pastEpochs.add(this.epoch);
      this.epoch = session.epoch;
      this.seq = session.seq;
      return true;
    }
    if (session.seq < this.seq) return false;
    this.seq = session.seq;
    return true;
  }

  /** Whether this page has seen what the server knows. A running request brings its own answer. */
  isCurrent(answer: Pick<AliveAnswer, "epoch" | "seq">): boolean {
    if (this.userId === null || this.held || this.pumping || this.transferring || this.reporting) return true;
    return answer.epoch === this.epoch && this.seq >= answer.seq;
  }

  /** A `PlayerSession` from an event or an answer. */
  receive(session: PlayerSession): void {
    if (this.userId === null || this.resting) return;
    if (!this.note(session)) return;
    if (session.revision <= this.blockedRevision) return;
    this.stopWaiting();
    // Now and not when it is applied: the next session may replace this one before.
    this.showNotice(session);
    this.incoming = session;
    void this.pump();
  }

  /** The user logs out; the server notices that by itself. */
  loggedOut(): void {
    this.phase = "offline";
    this.activeIsMe = false;
  }

  /**
   * The user switches the offline mode on. The server gives this device up at once instead of after 45 s without a sign,
   * and this page remembers that state, so that what is heard until it comes back counts as its successor.
   */
  async part(): Promise<void> {
    if (this.userId === null || this.resting || this.phase !== "synced") return;
    await this.report();
    this.parting = true;
    this.goOffline();
    try {
      await api.post("/api/player/leave", { client_id: this.clientId });
      const session = await api.getFresh<PlayerSession>("/api/player");
      if (!this.parting || this.base === null || session.active !== null) return;
      this.base.revision = session.revision;
      this.saveMeta();
    } catch {
      // The server notices by itself.
    }
  }

  /** The page closes. */
  leave(): void {
    if (this.userId === null || useConnection.getState().offlineMode) return;
    this.loggedOut();
    void fetch("/api/player/leave", {
      method: "POST",
      keepalive: true,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: this.clientId }),
    }).catch(() => {});
  }

  // --- actions of the user --------------------------------------------------------------------------

  private record(action: SessionAction): void {
    if (!this.run(action)) return;
    if (!action.automatic) this.lastActionAt = performance.now();
    if (this.phase === "offline") {
      this.setDirty(true);
      return;
    }
    this.pending.push(action);
    void this.pump();
  }

  /** Apply the action to the store; false when it changed nothing the session knows. */
  private run(action: SessionAction): boolean {
    const before = usePlayer.getState();
    action.run();
    const after = usePlayer.getState();
    const moved =
      before.positionMs !== after.positionMs ||
      before.index !== after.index ||
      currentTrack(before)?.id !== currentTrack(after)?.id;
    if (moved) this.positionSet = true;
    if (moved || before.isPlaying !== after.isPlaying) this.setAnchor(after.positionMs);
    return (
      moved ||
      before.queue !== after.queue ||
      before.originalQueue !== after.originalQueue ||
      before.context !== after.context ||
      before.shuffle !== after.shuffle ||
      before.repeat !== after.repeat ||
      before.isPlaying !== after.isPlaying
    );
  }

  /** Move the music to another device, or here. */
  async transfer(target: Pick<Target, "kind" | "id">): Promise<void> {
    if (this.transferring) return;
    this.transferring = true;
    const here = target.kind === "client" && target.id === this.clientId;
    const state = usePlayer.getState();
    if (here && state.role === "remote") {
      // Start inside the tap; afterwards iOS would refuse to play.
      usePlayer.setState({ role: "local", seekRequest: state.positionMs });
    }
    try {
      const session = await api.post<PlayerSession>("/api/player/transfer", {
        kind: target.kind,
        id: target.id,
        client_id: this.clientId,
      });
      this.lastActionAt = performance.now();
      this.incoming = null;
      this.receive(session);
    } catch (error) {
      this.needsLoad = true;
      throw error;
    } finally {
      this.transferring = false;
      void this.pump();
    }
  }

  /** Another device wants the music to play here. */
  async acceptTransfer(transferId: string): Promise<void> {
    if (this.userId === null || this.resting) return;
    try {
      this.receive(
        await api.post<PlayerSession>(`/api/player/transfer/${encodeURIComponent(transferId)}/accept`),
      );
    } catch {
      // Too late or no connection: the music stays where it is and the server tells everyone.
    }
  }

  /** Set the volume of the active device. */
  setVolume(volume: number): void {
    const state = usePlayer.getState();
    this.volumeSetAt = performance.now();
    if (state.role === "local") {
      state.setVolume(volume);
      if (!this.activeIsMe) return;
    } else {
      if (state.target === null) return;
      usePlayer.setState({ target: { ...state.target, volume } });
    }
    if (this.volumeTimer !== null) return;
    this.volumeTimer = setTimeout(() => {
      this.volumeTimer = null;
      const { role, target } = usePlayer.getState();
      if (role === "local") void this.report();
      else if (target !== null && target.volume !== null) {
        void api.put("/api/player/volume", { volume: target.volume }).catch(() => this.load());
      }
    }, VOLUME_MS);
  }

  /** `player_volume`: another device or the speaker itself changed the volume of the active device. */
  receiveVolume(volume: number | null, seq = this.seq): void {
    this.seq = Math.max(this.seq, seq);
    const state = usePlayer.getState();
    if (this.activeIsMe) {
      if (volume !== null) state.setVolume(volume);
    } else if (state.target !== null && performance.now() - this.volumeSetAt > VOLUME_ECHO_MS) {
      usePlayer.setState({ target: { ...state.target, volume } });
    }
  }

  /** The browser refused to start the sound. */
  async playBlocked(): Promise<void> {
    usePlayer.setState({
      isPlaying: false,
      notice: { code: "play_blocked", name: null, key: `blocked:${performance.now()}` },
    });
    if (!this.activeIsMe || this.phase !== "synced" || this.pending.length > 0) {
      if (this.phase === "synced") this.pending.push({ run: () => {}, automatic: false });
      void this.pump();
      return;
    }
    this.blockedRevision = this.base?.revision ?? -1;
    try {
      this.receive(await api.post<PlayerSession>("/api/player/blocked", { client_id: this.clientId }));
    } catch {
      this.load();
    } finally {
      this.blockedRevision = -1;
    }
  }

  // --- reports --------------------------------------------------------------------------------------

  /** Tell the server where the sound is. The answer repairs events that were missed. */
  async report(): Promise<void> {
    if (!this.activeIsMe || this.phase !== "synced" || this.base === null || this.resting) return;
    if (this.reporting) {
      this.reportAgain = true;
      return;
    }
    const state = usePlayer.getState();
    this.reporting = true;
    try {
      const session = await api.post<PlayerSession>("/api/player/progress", {
        client_id: this.clientId,
        position_revision: this.base.positionRevision,
        position_ms: Math.round(state.positionMs),
        duration_ms: state.durationMs > 0 ? Math.round(state.durationMs) : null,
        is_playing: state.isPlaying && !state.waitingForNetwork,
        volume: supportsVolume() ? state.volume : null,
      });
      this.receive(session);
    } catch (error) {
      if (errorCode(error) === "not_active") {
        this.goOffline();
        this.load();
      }
    } finally {
      this.reporting = false;
      if (this.reportAgain) {
        this.reportAgain = false;
        void this.report();
      }
    }
  }

  private setAnchor(positionMs: number): void {
    this.anchor = { positionMs, at: performance.now() };
  }

  /** While another device plays, the position shown here runs on by itself. */
  private tick(): void {
    const state = usePlayer.getState();
    if (state.role !== "remote" || !state.isPlaying) return;
    const position = this.anchor.positionMs + performance.now() - this.anchor.at;
    state.setPosition(Math.round(state.durationMs > 0 ? Math.min(position, state.durationMs) : position));
  }

  // --- synchronization ------------------------------------------------------------------------------

  private async pump(): Promise<void> {
    if (this.pumping || this.transferring || this.resting) return;
    this.pumping = true;
    try {
      while (this.userId !== null && !this.transferring && !this.resting) {
        if (this.needsLoad) {
          this.needsLoad = false;
          const session = await api.get<PlayerSession>("/api/player");
          // An event may have overtaken this answer.
          if (this.note(session)) this.incoming = session;
        } else if (this.incoming !== null && (this.phase !== "synced" || this.pending.length === 0)) {
          const session = this.incoming;
          this.incoming = null;
          await this.handle(session);
        } else if (this.pending.length > 0 && this.phase === "synced") {
          await this.send();
        } else {
          break;
        }
      }
    } catch (error) {
      this.contactLost(error);
    } finally {
      this.pumping = false;
    }
  }

  private contactLost(error: unknown): void {
    if (this.userId === null || this.held) return;
    const starting = this.phase === "starting";
    if (this.pending.length > 0) {
      this.pending = [];
      this.setDirty(true);
    }
    if (starting) void restorePlayerState(this.userId);
    this.goOffline();
    if (errorCode(error) === "not_authenticated") return;
    if (errorCode(error) === "offline") void checkConnection();
    if (this.retryTimer !== null) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.phase === "offline" && useConnection.getState().online) this.load();
    }, RETRY_MS);
  }

  /** Without the server this page only plays for itself. A remote control keeps what it showed, paused. */
  private goOffline(): void {
    if (this.userId === null || this.held) return;
    if (this.phase === "starting" && this.base === null) {
      const local = readLocal(this.userId);
      this.base = {
        epoch: null,
        seq: -1,
        revision: local?.revision ?? -1,
        positionRevision: -1,
        queueRevision: null,
      };
      if (local?.changed_offline) this.dirty = true;
    }
    this.phase = "offline";
    if (this.pending.length > 0) {
      this.pending = [];
      this.setDirty(true);
    }
    if (usePlayer.getState().role === "remote") {
      usePlayer.setState({ role: "local", isPlaying: false, target: null });
      if (this.base !== null) this.base.isPlaying = false;
    }
    usePlayer.setState({ pendingTarget: null });
  }

  private setDirty(dirty: boolean): void {
    this.dirty = dirty;
    this.saveMeta();
  }

  private saveMeta(): void {
    if (this.userId === null || this.base === null) return;
    updateLocalMeta(this.userId, { revision: this.base.revision, changed_offline: this.dirty });
  }

  private isMe(session: PlayerSession): boolean {
    return session.active?.kind === "client" && session.active.id === this.clientId;
  }

  private async handle(session: PlayerSession): Promise<void> {
    const base = this.base;
    // An answer that was adopted meanwhile may be newer.
    if (base !== null && this.phase === "synced" && session.epoch === base.epoch && session.seq < base.seq) {
      return;
    }
    if (this.phase === "starting") {
      await this.begin(session);
      return;
    }
    const { role, isPlaying } = usePlayer.getState();
    const playing = role === "local" && isPlaying;
    const me = this.isMe(session);
    if (this.phase === "synced") {
      // Playing although nobody is active: the server restarted or missed the reports.
      if (playing && session.active === null) await this.claim();
      else await this.apply(session);
      return;
    }
    const known = session.revision === this.base?.revision;
    if (playing && (!me || (this.dirty && !known))) {
      await this.claim();
      return;
    }
    if (this.dirty && known && (me || session.active === null)) {
      await this.sendOfflineChanges(session);
      return;
    }
    await this.apply(session);
  }

  /** The first session after opening the app. */
  private async begin(session: PlayerSession): Promise<void> {
    const local = this.userId !== null ? readLocal(this.userId) : null;
    if (this.pending.length > 0) {
      // Tapped before the session was known: do it on the active device.
      await this.rebase(session, []);
      return;
    }
    if (local?.changed_offline && local.revision === session.revision && session.active === null) {
      await restorePlayerState(this.userId as number);
      if (this.pending.length === 0) {
        await this.sendOfflineChanges(session);
        return;
      }
    }
    await this.apply(session);
  }

  private async sendOfflineChanges(session: PlayerSession): Promise<void> {
    if (this.phase === "starting" || this.base === null) {
      this.base = {
        epoch: session.epoch,
        seq: session.seq,
        revision: session.revision,
        positionRevision: session.position_revision,
        queueRevision: null,
      };
    }
    this.activeIsMe = this.isMe(session);
    this.phase = "synced";
    this.positionSet = true;
    try {
      await this.patch(false);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status === 0 || error.status >= 500) throw error;
      this.needsLoad = true; // Someone else was faster: their session wins.
    }
    this.setDirty(false);
  }

  private async send(): Promise<void> {
    const batch = this.pending;
    this.pending = [];
    const automatic = batch.every((action) => action.automatic);
    try {
      await this.patch(automatic);
    } catch (error) {
      const code = errorCode(error);
      if (code === "player_conflict") {
        const session = await api.get<PlayerSession>("/api/player");
        const moved = session.position_revision !== this.base?.positionRevision;
        await this.rebase(session, automatic && moved ? [] : batch);
      } else if (code === "not_active") {
        this.goOffline();
        this.needsLoad = true;
      } else if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        // Refused, for example a queue that is too long: show what the server has.
        await this.apply(await api.get<PlayerSession>("/api/player"));
      } else {
        this.pending = [...batch, ...this.pending];
        throw error;
      }
    }
  }

  /** Send the difference between the store and what the server knows. */
  private async patch(automatic: boolean): Promise<void> {
    const base = this.base;
    if (base === null) return;
    const state = usePlayer.getState();
    // After the last track the element starts over with the next "play".
    const finished = automatic && !state.isPlaying;
    const changes = changesSince(base, state, finished ? 0 : this.positionSet ? state.positionMs : null);
    this.positionSet = false;
    if (Object.keys(changes).length === 0) return;
    const session = await api.patch<PlayerSession>("/api/player", {
      client_id: this.clientId,
      base_revision: base.revision,
      automatic,
      changes,
    });
    if (session.revision !== base.revision + 1) {
      // The server dropped deleted tracks: the result is not what was sent.
      this.base = { ...baseOf(state, session), queueRevision: null };
      await this.apply(session);
      return;
    }
    this.adopt(state, session);
  }

  /** The server now has exactly `state`. */
  private adopt(state: PlayerStoreState, session: PlayerSession): void {
    if (this.held) return;
    this.note(session);
    const wasMe = this.activeIsMe;
    this.base = baseOf(state, session);
    this.activeIsMe = this.isMe(session);
    this.phase = "synced";
    this.showNotice(session);
    const now = usePlayer.getState();
    const role = session.active !== null && !this.activeIsMe ? "remote" : "local";
    usePlayer.setState({
      role,
      target: session.active,
      pendingTarget: session.pending,
      ...(role === "remote" ? { durationMs: session.duration_ms ?? 0 } : {}),
      // The other device was gone, so "play" plays here.
      ...(role === "local" && now.role === "remote" ? { seekRequest: now.positionMs } : {}),
    });
    this.setDirty(false);
    if (this.activeIsMe && (state.isPlaying || !wasMe)) void this.report();
  }

  /** Load what others changed and repeat the user's actions once on top of it. */
  private async rebase(session: PlayerSession, batch: SessionAction[]): Promise<void> {
    const waiting = this.pending;
    this.pending = [];
    this.positionSet = false;
    const applied = await this.apply(session, true);
    const actions = [...batch, ...waiting, ...this.pending];
    this.pending = applied ? [] : actions;
    if (!applied) return;
    for (const action of actions) this.run(action);
    if (actions.length === 0) return;
    try {
      await this.patch(actions.every((action) => action.automatic));
    } catch (error) {
      if (!(error instanceof ApiError) || error.status === 0 || error.status >= 500) {
        this.pending = [...actions, ...this.pending];
        throw error;
      }
      this.needsLoad = true;
    }
  }

  private async claim(): Promise<void> {
    const state = usePlayer.getState();
    this.pending = [];
    this.positionSet = false;
    const session = await api.post<PlayerSession>("/api/player/claim", {
      client_id: this.clientId,
      action_age_ms: Math.max(0, Math.round(performance.now() - this.lastActionAt)),
      is_playing: state.isPlaying,
      position_ms: Math.round(state.positionMs),
      state: {
        queue: ids(state.queue),
        original_queue: state.originalQueue ? ids(state.originalQueue) : null,
        queued: queuedPositions(state.queue),
        index: state.index,
        context: state.context,
        shuffle: state.shuffle,
        repeat: state.repeat,
      },
    });
    if (this.isMe(session) && session.revision === session.position_revision) {
      this.adopt(state, session);
      return;
    }
    if (this.base !== null) this.base.queueRevision = null;
    await this.apply(session, true);
  }

  /** Make the store show `session`. False when newer news arrived while its queue was loading. */
  private async apply(session: PlayerSession, force = false): Promise<boolean> {
    if (this.held) return false;
    this.note(session);
    const me = this.isMe(session);
    const role = session.active !== null && !me ? "remote" : "local";
    if (role === "remote" && usePlayer.getState().role === "local") {
      // Be silent at once, the queue may take a moment to load.
      usePlayer.setState({ role, target: session.active });
    }
    let queues: { queue: QueueTrack[]; originalQueue: Track[] | null } | null = null;
    if (session.queue_revision !== this.base?.queueRevision) {
      queues = await this.loadQueue(session);
      if (this.userId === null || this.held) return false;
      if (queues === null) {
        this.needsLoad = true;
        return false;
      }
      if (!force && this.phase === "synced" && this.pending.length > 0) {
        this.receive(session);
        return false;
      }
    }

    const state = usePlayer.getState();
    const queue = queues?.queue ?? state.queue;
    const originalQueue = queues ? queues.originalQueue : state.originalQueue;
    const track = queue[session.index] ?? null;
    const sameTrack = track !== null && track.id === currentTrack(state)?.id;
    const jumped =
      state.role === "remote" ||
      !this.activeIsMe ||
      session.position_revision !== this.base?.positionRevision ||
      !sameTrack;
    const seek =
      jumped &&
      role === "local" &&
      (state.role === "remote" ||
        !sameTrack ||
        Math.abs(session.position_ms - state.positionMs) > MIN_JUMP_MS);
    const becameActive = me && !this.activeIsMe;
    const keepVolume = performance.now() - this.volumeSetAt < VOLUME_ECHO_MS;
    const target =
      session.active !== null && keepVolume && state.target?.id === session.active.id
        ? { ...session.active, volume: state.target.volume }
        : session.active;

    this.showNotice(session);
    this.phase = "synced";
    this.activeIsMe = me;
    this.positionSet = false;
    if (role === "remote" || seek) this.setAnchor(session.position_ms);
    usePlayer.setState({
      queue,
      originalQueue,
      index: session.index,
      context: session.context,
      shuffle: session.shuffle,
      repeat: session.repeat,
      isPlaying: session.is_playing,
      role,
      target,
      pendingTarget: session.pending,
      ...(role === "remote" || seek ? { positionMs: session.position_ms } : {}),
      ...(seek ? { seekRequest: session.position_ms } : {}),
      ...(role === "remote" || !sameTrack ? { durationMs: session.duration_ms ?? 0 } : {}),
      ...(sameTrack ? {} : { waitingForNetwork: false }),
    });
    this.base = baseOf(usePlayer.getState(), session);
    this.setDirty(false);
    if (becameActive) void this.report();
    return true;
  }

  private async loadQueue(
    session: PlayerSession,
  ): Promise<{ queue: QueueTrack[]; originalQueue: Track[] | null } | null> {
    const answer = await api.get<PlayerQueue>("/api/player/queue");
    if (answer.queue_revision !== session.queue_revision) return null;
    const state = usePlayer.getState();
    const known = new Map<number, Track>();
    for (const track of [...state.queue, ...(state.originalQueue ?? [])]) known.set(track.id, track);
    const wanted = new Set([...answer.queue, ...(answer.original_queue ?? [])]);
    const missing = [...wanted].filter((id) => !known.has(id));
    for (let start = 0; start < missing.length; start += 1000) {
      const page = await api.get<{ items: Track[] }>(
        `/api/tracks?ids=${missing.slice(start, start + 1000).join(",")}`,
      );
      for (const track of page.items) known.set(track.id, track);
    }
    const find = (id: number): Track => known.get(id) ?? placeholder(id);
    const queued = new Set(answer.queued);
    return {
      queue: answer.queue.map((id, position) => withQueued(find(id), queued.has(position))),
      originalQueue: answer.original_queue ? answer.original_queue.map(find) : null,
    };
  }

  private showNotice(session: PlayerSession): void {
    const first = this.noticeKey === null;
    const key = `${session.notice ?? ""}:${session.revision}`;
    if (key === this.noticeKey) return;
    this.noticeKey = key;
    // Older than this page, or this device already said it itself.
    if (first || session.notice === null) return;
    if (session.notice === "play_blocked" && this.isMe(session)) return;
    // The lost device is this one, and it is back.
    if (session.notice === "target_lost" && this.activeIsMe) return;
    usePlayer.setState({ notice: { code: session.notice, name: session.notice_name, key } });
  }
}

export const playerSync = new PlayerSync(clientId);

export function usePlayerSync(userId: number | null): void {
  useEffect(() => {
    if (userId === null) return;
    playerSync.start(userId, typeof EventSource !== "undefined");
    function onPageHide() {
      // In the app the music goes on without this page.
      if (nativeApp === null) playerSync.leave();
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) playerSync.load();
    }
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      playerSync.stop();
    };
  }, [userId]);
}
