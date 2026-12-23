/**
 * Connection between the player store and the party on the server. While the user is in a party the store shows its
 * queue and position with `role: "party"`, so that every part of the player works without knowing about it. The actions
 * of the store become commands, and the own session (`player/session.ts`) waits.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { defineMessages, translator, useLocale } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { canSpeakInParty, clientId, supportsVolume } from "../lib/device";
import type {
  AliveAnswer,
  Party,
  PartyCommand,
  PartyQueue,
  PartySpeaker,
  PartyView,
  Track,
} from "../lib/types";
import { nativeApp } from "../native/app";
import { effectiveVolume, useNormalization } from "../player/normalization";
import { nextRepeat, trackUrl, type QueueTrack } from "../player/queue";
import { playerSync } from "../player/session";
import { setPartyActions, usePlayer, type PartyActions } from "../player/store";
import { useToast } from "../ui/Toast";
import { ServerClock } from "./clock";
import { Follower, type Timeline } from "./follower";
import tickUrl from "./tick.m4a?url";

const messages = defineMessages({
  en: {
    added: "“{title}” is in the party queue",
    addedMany: "{count} songs are in the party queue",
    notAdded: "Private songs cannot be played in a party",
    ended: "The party is over",
  },
  de: {
    added: "„{title}“ ist in der Party-Warteschlange",
    addedMany: "{count} Songs sind in der Party-Warteschlange",
    notAdded: "Private Songs lassen sich in einer Party nicht abspielen",
    ended: "Die Party ist vorbei",
  },
});

const OFFSET_KEY = "bs.party.offset";
export const MAX_OFFSET_MS = 500;
const TICK_MS = 250;
const VOLUME_MS = 200;
/** The slider ignores what the server says this long after the user moved it. */
const VOLUME_ECHO_MS = 1000;
/** A playlist is added in one command. */
const MAX_TRACKS = 1000;

function readOffset(): number {
  try {
    const stored = Number(localStorage.getItem(OFFSET_KEY));
    return Number.isFinite(stored) ? Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, stored)) : 0;
  } catch {
    return 0;
  }
}

interface PartyState {
  view: PartyView | null;
  /** Belongs to the device, like the volume. */
  offsetMs: number;
}

export const useParty = create<PartyState>(() => ({ view: null, offsetMs: readOffset() }));

export function partyOf({ view }: PartyState): Party | null {
  return view?.party ?? null;
}

/** The ticks take the way of the music, so that what was matched with them also fits the music. */
function tickLine(startAtMs: number | null): Timeline {
  return {
    entryId: -1,
    url: tickUrl,
    durationMs: Infinity,
    playing: true,
    startAtMs: startAtMs ?? 0,
    overlapMs: 0,
    gainDb: null,
    next: null,
  };
}

function isThisPage(speaker: Pick<PartySpeaker, "kind" | "id">): boolean {
  return speaker.kind === "client" && speaker.id === clientId;
}

/** The system may have stopped the sound while the page was in the background. */
function onVisible(run: () => void): () => void {
  const listener = () => {
    if (document.visibilityState === "visible") run();
  };
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

export class PartySync {
  private running = false;
  private epoch: string | null = null;
  private seq = -1;
  private pastEpochs = new Set<string>();
  private queueRevision: number | null = null;
  private loadingQueue = false;
  /** The user leaves on purpose and needs no message. */
  private leaving = false;
  private anchor = { positionMs: 0, at: 0 };
  private volumeSetAt = -Infinity;
  private volumeTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanups: Array<() => void> = [];
  private follower: Follower | null = null;

  constructor(
    private readonly clock = new ServerClock(),
    private readonly createFollower = (clock: ServerClock, onBlocked: () => void) => new Follower(clock, onBlocked),
  ) {}

  start(): void {
    this.stop();
    this.running = true;
    const ticker = setInterval(() => this.tick(), TICK_MS);
    this.cleanups = [
      () => clearInterval(ticker),
      useNormalization.subscribe(() => this.applyVolume()),
      usePlayer.subscribe((state, before) => {
        if (state.volume !== before.volume) this.applyVolume();
      }),
      useParty.subscribe((state) => {
        this.follower?.setOffset(state.offsetMs);
      }),
      onVisible(() => this.follower?.retry()),
    ];
  }

  stop(): void {
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    if (this.volumeTimer !== null) clearTimeout(this.volumeTimer);
    this.volumeTimer = null;
    if (partyOf(useParty.getState()) !== null) this.exit();
    useParty.setState({ view: null });
    this.running = false;
    this.epoch = null;
    this.seq = -1;
    this.pastEpochs.clear();
  }

  /** Whether this page has seen what the server knows. */
  isCurrent(answer: Pick<AliveAnswer, "epoch" | "party_seq">): boolean {
    // Servers before the party mode do not send it.
    if (!this.running || answer.party_seq === undefined) return true;
    return answer.epoch === this.epoch && this.seq >= answer.party_seq;
  }

  /** A `PartyView` from an event or an answer. */
  receive(view: PartyView | undefined): void {
    if (!this.running || view === undefined) return;
    if (view.epoch !== this.epoch) {
      if (this.pastEpochs.has(view.epoch)) return;
      if (this.epoch !== null) this.pastEpochs.add(this.epoch);
      this.epoch = view.epoch;
      this.clock.expect(view.epoch);
    } else if (view.seq < this.seq) {
      return;
    }
    this.seq = view.seq;
    const before = partyOf(useParty.getState());
    useParty.setState({ view });
    const { party } = view;
    if (party === null) {
      if (before === null) return;
      this.exit();
      if (!this.leaving) {
        useToast.getState().show(translator(messages, useLocale.getState().locale)("ended"));
      }
      return;
    }
    if (before?.id !== party.id) this.enter();
    const { start_at_ms: startAtMs, now_ms: nowMs, position_ms: pausedMs } = party;
    this.anchor = { positionMs: startAtMs === null ? pausedMs : nowMs - startAtMs, at: performance.now() };
    if (party.queue_revision !== this.queueRevision) void this.loadQueue();
    this.show(party);
  }

  private enter(): void {
    playerSync.hold(true);
    this.queueRevision = null;
    usePlayer.setState({
      role: "party",
      speaking: false,
      queue: [],
      originalQueue: null,
      index: -1,
      context: { type: null, id: null },
      isPlaying: false,
      positionMs: 0,
      durationMs: 0,
      shuffle: false,
      repeat: "off",
      seekRequest: null,
      waitingForNetwork: false,
      target: null,
      pendingTarget: null,
    });
    setPartyActions(this.actions);
  }

  private exit(): void {
    setPartyActions(null);
    this.silence();
    this.queueRevision = null;
    playerSync.hold(false);
    // Without a login nothing takes over.
    if (usePlayer.getState().role === "party") {
      usePlayer.setState({ role: "local", queue: [], index: -1, isPlaying: false, positionMs: 0, durationMs: 0 });
    }
  }

  private async loadQueue(): Promise<void> {
    if (this.loadingQueue) return;
    this.loadingQueue = true;
    try {
      for (;;) {
        const party = partyOf(useParty.getState());
        if (party === null || party.queue_revision === this.queueRevision) return;
        const answer = await api.get<PartyQueue>("/api/party/queue");
        const now = partyOf(useParty.getState());
        if (now === null || now.id !== party.id) return;
        this.queueRevision = answer.queue_revision;
        const queue = answer.entries.map(
          ({ id, track, added_by: addedBy }): QueueTrack => ({
            ...track,
            queued: addedBy !== null,
            entry: { id, addedBy },
          }),
        );
        usePlayer.setState({ queue });
        this.show(now);
        // Newer than the last event: that one is on its way.
        if (answer.queue_revision > now.queue_revision) return;
      }
    } catch {
      // Not reachable: the next event, or the state after connecting again, tries it once more.
    } finally {
      this.loadingQueue = false;
    }
  }

  /** Make the store and the speaker follow the party. */
  private show(party: Party): void {
    const state = usePlayer.getState();
    const index = state.queue.findIndex((track) => track.entry?.id === party.entry_id);
    const mine = party.speakers.find(isThisPage);
    usePlayer.setState({
      index,
      isPlaying: party.is_playing,
      positionMs: this.position(),
      durationMs: party.duration_ms ?? 0,
      shuffle: party.shuffle,
      repeat: party.repeat,
      speaking: mine !== undefined,
    });
    if (mine === undefined) {
      this.silence();
      return;
    }
    if (mine.volume !== null && supportsVolume() && performance.now() - this.volumeSetAt > VOLUME_ECHO_MS) {
      state.setVolume(mine.volume);
    }
    const calibrating = party.calibration_at_ms !== null;
    if (nativeApp !== null && !calibrating) this.stopFollower();
    else this.speak().set(calibrating ? tickLine(party.calibration_at_ms) : this.timeline(party));
  }

  private timeline(party: Party): Timeline | null {
    const { queue } = usePlayer.getState();
    const find = (id: number | null) => {
      const track = id === null ? undefined : queue.find(({ entry }) => entry?.id === id);
      return id === null || track === undefined
        ? null
        : { entryId: id, url: trackUrl(track), gainDb: track.gain_db };
    };
    const current = find(party.entry_id);
    if (current === null) return null;
    return {
      ...current,
      durationMs: party.duration_ms ?? Infinity,
      playing: party.is_playing && party.start_at_ms !== null,
      startAtMs: party.start_at_ms ?? 0,
      overlapMs: party.overlap_ms,
      next: find(party.next_entry_id),
    };
  }

  // --- this page as a speaker ------------------------------------------------------------------------

  /** The Android app plays the music by itself (`player/nativeEngine.ts`); there the page only ticks. */
  private speak(): Follower {
    if (this.follower === null) {
      this.follower = this.createFollower(this.clock, () => {
        usePlayer.setState({
          notice: { code: "play_blocked", name: null, key: `blocked:${performance.now()}` },
        });
      });
      this.follower.setOffset(useParty.getState().offsetMs);
      this.applyVolume();
      void this.clock.start();
    }
    return this.follower;
  }

  private stopFollower(): void {
    this.follower?.stop();
    this.follower = null;
    this.clock.stop();
  }

  private silence(): void {
    this.stopFollower();
    if (usePlayer.getState().speaking) usePlayer.setState({ speaking: false });
  }

  private applyVolume(): void {
    if (this.follower === null || !supportsVolume()) return;
    const { volume } = usePlayer.getState();
    const { enabled } = useNormalization.getState();
    this.follower.setVolume((gainDb) => effectiveVolume(volume, gainDb, enabled));
  }

  setOffset(offsetMs: number): void {
    useParty.setState({ offsetMs });
    try {
      localStorage.setItem(OFFSET_KEY, String(offsetMs));
    } catch {
      // storage unavailable: only until the page closes
    }
  }

  /** For everybody in the party; 0 is off. */
  async setCrossfade(seconds: number): Promise<void> {
    await this.send({ type: "crossfade", seconds });
  }

  /** All pages that are speakers tick together, until somebody ends it. */
  async calibrate(on: boolean): Promise<void> {
    await this.send({ type: "calibrate", on });
  }

  /** Switch a device on or off as a speaker. */
  async setSpeaker(kind: PartySpeaker["kind"], id: string, on: boolean): Promise<void> {
    if (on && nativeApp === null && isThisPage({ kind, id })) {
      const party = partyOf(useParty.getState());
      this.speak().unlock(party === null ? null : this.timeline(party));
    }
    try {
      this.receive(await api.put<PartyView>("/api/party/speakers", { kind, id, on }));
    } catch (error) {
      if (on && isThisPage({ kind, id })) this.silence();
      throw error;
    }
  }

  setVolume(speaker: Pick<PartySpeaker, "kind" | "id">, volume: number): void {
    if (isThisPage(speaker)) {
      this.volumeSetAt = performance.now();
      usePlayer.getState().setVolume(volume);
    }
    if (this.volumeTimer !== null) clearTimeout(this.volumeTimer);
    this.volumeTimer = setTimeout(() => {
      this.volumeTimer = null;
      void api
        .put("/api/party/speakers/volume", { kind: speaker.kind, id: speaker.id, volume })
        .catch(() => void this.load());
    }, VOLUME_MS);
  }

  // --- position ----------------------------------------------------------------------------------------

  /** Where the party is now, as exact as one answer of the server; negative before the common start. */
  rawPosition(): number {
    const playing = partyOf(useParty.getState())?.is_playing ?? false;
    return this.anchor.positionMs + (playing ? performance.now() - this.anchor.at : 0);
  }

  private position(): number {
    const durationMs = partyOf(useParty.getState())?.duration_ms ?? Infinity;
    return Math.round(Math.min(Math.max(0, this.rawPosition()), durationMs));
  }

  private tick(): void {
    const state = usePlayer.getState();
    if (state.role === "party" && state.isPlaying) state.setPosition(this.position());
  }

  // --- requests ------------------------------------------------------------------------------------------

  async load(): Promise<void> {
    try {
      this.receive(await api.get<PartyView>("/api/party"));
    } catch {
      // The event stream brings the state when the server is back.
    }
  }

  /** `POST`, `PUT` or `DELETE` that answers with the new state. */
  async change(method: "post" | "put" | "delete", path: string, body?: Record<string, unknown>): Promise<void> {
    this.receive(await api[method]<PartyView>(`/api/party${path}`, body));
  }

  /** Leave the party, or end it for everybody. */
  async leave(forAll = false): Promise<void> {
    this.leaving = true;
    try {
      await (forAll ? this.change("delete", "") : this.change("post", "/leave"));
    } finally {
      this.leaving = false;
    }
  }

  /** Nothing of the party reaches this device any more, whether the server knows it or not. */
  drop(): void {
    if (partyOf(useParty.getState()) === null) return;
    useParty.setState({ view: null });
    this.exit();
  }

  async accept(partyId: string): Promise<void> {
    if (partyOf(useParty.getState()) !== null) await this.leave();
    await this.change("post", `/invitations/${partyId}/accept`);
  }

  private async send(command: PartyCommand): Promise<number> {
    try {
      const answer = await api.post<PartyView & { added: number }>("/api/party/command", { command });
      this.receive(answer);
      return answer.added;
    } catch (error) {
      useToast.getState().show(errorMessage(error, useLocale.getState().locale));
      // What was shown in advance did not happen.
      this.queueRevision = null;
      void this.load();
      return -1;
    }
  }

  private async add(tracks: Track[], atFront = false): Promise<void> {
    const ids = tracks.filter((track) => track.status === "ready").map((track) => track.id);
    if (ids.length === 0) return;
    const added = await this.send({ type: "add", track_ids: ids.slice(0, MAX_TRACKS), at_front: atFront });
    if (added < 0) return;
    const t = translator(messages, useLocale.getState().locale);
    const [first] = tracks;
    useToast
      .getState()
      .show(
        added === 0 ? t("notAdded") : added === 1 && first ? t("added", { title: first.title }) : t("addedMany", { count: added }),
      );
  }

  private async play(): Promise<void> {
    const party = partyOf(useParty.getState());
    this.follower?.retry();
    if (party === null || party.is_playing) return;
    if (party.speakers.length === 0 && canSpeakInParty()) {
      // Nobody would hear it otherwise.
      try {
        await this.setSpeaker("client", clientId, true);
      } catch (error) {
        useToast.getState().show(errorMessage(error, useLocale.getState().locale));
        return;
      }
    }
    await this.send({ type: "play" });
  }

  private entryAt(index: number): number | null {
    return usePlayer.getState().queue[index]?.entry?.id ?? null;
  }

  private onCurrent(build: (entryId: number) => PartyCommand): void {
    const entryId = partyOf(useParty.getState())?.entry_id ?? null;
    if (entryId !== null) void this.send(build(entryId));
  }

  private readonly actions: PartyActions = {
    // A tap must not take the queue away from everybody: the song joins it.
    playContext: (tracks, startIndex) => {
      const track = tracks[startIndex];
      if (track !== undefined) void this.add([track]);
    },
    // There is none in a party: its songs are private.
    startRadio: () => {},
    playNext: (tracks) => void this.add(tracks, true),
    addToQueue: (tracks) => void this.add(tracks),
    // The commands name the new state, so that two people who press at once do not cancel each other.
    toggleShuffle: () => {
      const on = !usePlayer.getState().shuffle;
      usePlayer.setState({ shuffle: on });
      void this.send({ type: "shuffle", on });
    },
    cycleRepeat: () => {
      const mode = nextRepeat(usePlayer.getState().repeat);
      usePlayer.setState({ repeat: mode });
      void this.send({ type: "repeat", mode });
    },
    moveInQueue: (from, to) => {
      const { queue, index } = usePlayer.getState();
      const entryId = this.entryAt(from);
      const toEntryId = this.entryAt(to);
      if (entryId === null || toEntryId === null || from === to || Math.min(from, to) <= index) return;
      const next = [...queue];
      next.splice(to, 0, ...next.splice(from, 1));
      usePlayer.setState({ queue: next });
      void this.send({ type: "move", entry_id: entryId, to_entry_id: toEntryId });
    },
    removeFromQueue: (index) => {
      const entryId = this.entryAt(index);
      if (entryId === null || index <= usePlayer.getState().index) return;
      usePlayer.setState((state) => ({ queue: state.queue.filter((_, position) => position !== index) }));
      void this.send({ type: "remove", entry_id: entryId });
    },
    clearUpcoming: (part = "all") => void this.send({ type: "clear", part }),
    playFromQueue: (index) => {
      const entryId = this.entryAt(index);
      if (entryId !== null) void this.send({ type: "jump", entry_id: entryId });
    },
    play: () => void this.play(),
    pause: () => void this.send({ type: "pause" }),
    toggle: () => {
      if (usePlayer.getState().isPlaying) void this.send({ type: "pause" });
      else void this.play();
    },
    next: () => this.onCurrent((entryId) => ({ type: "next", entry_id: entryId })),
    previous: () => this.onCurrent((entryId) => ({ type: "previous", entry_id: entryId })),
    seek: (ms) => {
      const positionMs = Math.max(0, Math.round(ms));
      this.anchor = { positionMs, at: performance.now() };
      usePlayer.getState().setPosition(positionMs);
      this.onCurrent((entryId) => ({ type: "seek", entry_id: entryId, position_ms: positionMs }));
    },
    // The server changes the tracks, and the Android app does not play a party.
    ended: () => {},
    follow: () => {},
  };
}

export const partySync = new PartySync();

export function usePartySync(userId: number | null): void {
  useEffect(() => {
    if (userId === null) return;
    partySync.start();
    return () => partySync.stop();
  }, [userId]);
}
