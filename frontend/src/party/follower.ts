/**
 * Makes this page a speaker of a party: plays what the timeline of the server says, at the time it says. It never
 * writes to the player store; the server decides what plays. `AudioEngine` is for the own session and rests meanwhile.
 */
import { isIos } from "../lib/platform";
import { fadeGains } from "../player/crossfade";
import type { ServerClock } from "./clock";

/** While playing, position 0 of the track is heard at the server time `startAtMs`. */
export interface Timeline {
  entryId: number;
  url: string;
  durationMs: number;
  playing: boolean;
  startAtMs: number;
  /** The next track begins this long before the end; above 0 the two fade. */
  overlapMs: number;
  gainDb: number | null;
  next: { entryId: number; url: string; gainDb: number | null } | null;
}

/** What plays after this line, before the server has announced it. */
function following(line: Timeline): Timeline | null {
  if (!line.playing || line.next === null) return null;
  return {
    ...line.next,
    playing: true,
    startAtMs: line.startAtMs + line.durationMs - line.overlapMs,
    durationMs: Infinity,
    overlapMs: 0,
    next: null,
  };
}

function sameSound(a: Timeline, b: Timeline): boolean {
  return (
    a.entryId === b.entryId && a.url === b.url && a.playing === b.playing && Math.abs(a.startAtMs - b.startAtMs) < 1
  );
}

/** No divisor of the steps in which browsers update `currentTime`. */
const SAMPLE_MS = 17;
/** Samples per decision, about half a second. */
const WINDOW = 30;
/** Further away: seek. Nearer: change the speed a little. */
const JUMP_MS = 150;
/** Starts a correction when two decisions agree, and ends it. */
const DEADBAND_MS = 6;
const GOAL_MS = 2;
const FAST = 0.02;
/** Close to the goal, where nobody hears it. */
const FINE = 0.004;
const FINE_BELOW_MS = 25;
/** After a start or jump the position is not reliable for a moment. */
const SETTLE_MS = 350;
/** The slider moves in many small steps; only where it rests is worth a jump. */
const OFFSET_PAUSE_MS = 120;
/** Joining while it plays: time to load and seek before the sound begins. */
const JOIN_LEAD_MS = 200;
const MAX_LEAD_MS = 500;
/** The next track gets ready this long before it is heard, so that there is no gap. */
const AHEAD_MS = 400;
/** The old track is stopped at the latest this long after its end. */
const TAIL_MS = 500;

/**
 * Firefox updates `currentTime` in steps of about 30 ms. Between two steps the value is too old, never too new: the
 * upper end of the samples is right, and the median would wander with the steps.
 */
export function estimate(samples: number[]): number {
  return [...samples].sort((a, b) => a - b)[Math.floor(samples.length * 0.9)] ?? 0;
}

function clamp(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, value));
}

export class Follower {
  private offsetMs = 0;
  private offsetTimer: ReturnType<typeof setTimeout> | null = null;
  private current: HTMLAudioElement;
  /** iOS plays without a tap only on an element that was started by one, so there is no second one. */
  private spare: HTMLAudioElement | null;
  private line: Timeline | null = null;
  /** The line before, while its track still plays to its end in the spare element. */
  private outgoing: Timeline | null = null;
  private volumeOf: (gainDb: number | null) => number = () => 1;
  private samples: number[] = [];
  private correcting = false;
  private previousError: number | null = null;
  private settleUntil = 0;
  /** From `play()` or a jump to the sound; learned from the first measurement after it. */
  private lead = { start: 40, seek: 60 };
  private learning: "start" | "seek" | null = null;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private sampleTimer: ReturnType<typeof setInterval> | null = null;
  /** Counts the starts: a newer one ends those that still wait for the audio. */
  private run = 0;

  constructor(
    private readonly clock: Pick<ServerClock, "now">,
    private readonly onBlocked: () => void,
    createAudio: () => HTMLAudioElement = () => new Audio(),
    singleElement = isIos(),
  ) {
    this.current = createAudio();
    this.spare = singleElement ? null : createAudio();
    for (const element of this.elements()) {
      element.preload = "auto";
      element.preservesPitch = false;
      element.addEventListener("ended", this.handleEnded);
    }
  }

  private elements(): HTMLAudioElement[] {
    return this.spare === null ? [this.current] : [this.current, this.spare];
  }

  /** Call it inside a tap: browsers allow sound later only on elements that were started by one. */
  unlock(line: Timeline | null): void {
    const urls = [line?.url, line?.next?.url ?? line?.url];
    this.elements().forEach((element, position) => {
      const url = urls[position];
      if (!element.src && url !== undefined) element.src = url;
      if (!element.src || !element.paused) return;
      void element.play()?.catch(() => {});
      element.pause();
    });
  }

  stop(): void {
    this.set(null);
    if (this.sampleTimer !== null) clearInterval(this.sampleTimer);
    this.sampleTimer = null;
    document.removeEventListener("visibilitychange", this.handleVisibility);
    if (this.offsetTimer !== null) clearTimeout(this.offsetTimer);
    this.offsetTimer = null;
    for (const element of this.elements()) {
      element.removeAttribute("src");
      element.load();
    }
  }

  /** The volume of a track with this `gain_db`. */
  setVolume(volumeOf: (gainDb: number | null) => number): void {
    this.volumeOf = volumeOf;
    this.applyVolume();
  }

  private applyVolume(): void {
    const { line, outgoing, spare } = this;
    let incoming = 1;
    if (outgoing !== null && spare !== null && line !== null) {
      const passed = Math.max(0, this.wanted(line) ?? 0);
      const gains =
        outgoing.overlapMs > 0 ? fadeGains(passed / outgoing.overlapMs) : { incoming: 1, outgoing: 1 };
      incoming = gains.incoming;
      spare.volume = this.volumeOf(outgoing.gainDb) * gains.outgoing;
    }
    this.current.volume = this.volumeOf(line?.gainDb ?? null) * incoming;
  }

  /** Above 0: this device is heard too late (Bluetooth), so it plays earlier. Heard at once, not step by step. */
  setOffset(offsetMs: number): void {
    if (offsetMs === this.offsetMs) return;
    this.offsetMs = offsetMs;
    if (this.offsetTimer !== null) clearTimeout(this.offsetTimer);
    this.offsetTimer = setTimeout(() => {
      this.offsetTimer = null;
      const { current: audio, line } = this;
      if (line?.playing === true && !audio.paused && !audio.ended) this.jump(audio, line);
    }, OFFSET_PAUSE_MS);
  }

  /** The server announced something; `null` is silence. */
  set(line: Timeline | null): void {
    const before = this.line;
    const { outgoing } = this;
    if (before !== null && line !== null && outgoing !== null && sameSound(line, outgoing)) {
      // The server has not come to the next track yet. This page is ahead, and right when both mean the same one.
      const next = following(line);
      if (next !== null && sameSound(next, before)) return;
    }
    const same = before !== null && line !== null && sameSound(before, line);
    if (!same) this.endOutgoing();
    this.line = line;
    if (line !== null) this.enter(line);
    this.applyVolume();
    // Also when the browser refused it: only a tap helps then.
    if (same && line.playing) return;
    this.cancelStart();
    if (line === null || !line.playing) {
      this.current.pause();
      return;
    }
    if (this.sampleTimer === null) {
      this.sampleTimer = setInterval(() => this.sample(), SAMPLE_MS);
      document.addEventListener("visibilitychange", this.handleVisibility);
    }
    void this.begin(line);
  }

  /** Again after the browser refused to play, now inside a tap. */
  retry(): void {
    if (this.line?.playing !== true || !this.current.paused) return;
    this.cancelStart();
    this.unlock(this.line);
    void this.begin(this.line);
  }

  private cancelStart(): void {
    this.run += 1;
    if (this.startTimer !== null) clearTimeout(this.startTimer);
    this.startTimer = null;
  }

  /** Loads the track also while paused, so that the start only has to play. */
  private enter(line: Timeline): void {
    if (!this.current.src.endsWith(line.url)) {
      if (this.spare?.src.endsWith(line.url)) {
        const { current } = this;
        this.current = this.spare;
        this.spare = current;
        current.pause();
      } else {
        this.current.src = line.url;
      }
      this.current.playbackRate = 1;
    }
    // While the old track fades out there is no element for the one after this.
    if (this.spare === null || line.next === null || this.outgoing !== null) return;
    if (!this.spare.src.endsWith(line.next.url)) this.spare.src = line.next.url;
    else if (this.spare.currentTime > 0) this.spare.currentTime = 0;
  }

  /** The next track gets ready in the spare element, and the current one plays to its end. */
  private advance(line: Timeline): void {
    const next = following(line);
    const { spare, current } = this;
    if (next === null || spare === null || this.outgoing !== null) return;
    // Not loaded yet: tried again until the end.
    if (!spare.src.endsWith(line.next?.url ?? "") || spare.readyState < 3) return;
    this.cancelStart();
    this.current = spare;
    this.spare = current;
    this.outgoing = line;
    this.line = next;
    spare.playbackRate = 1;
    this.applyVolume();
    void this.begin(next);
  }

  /** The old track falls silent, and its element loads what comes next. */
  private endOutgoing(): void {
    if (this.outgoing === null) return;
    this.outgoing = null;
    this.spare?.pause();
    if (this.line !== null) this.enter(this.line);
    this.applyVolume();
  }

  /** Where the sound of this device should be now; negative before the start. */
  private wanted(line: Timeline): number | null {
    const now = this.clock.now();
    return now === null ? null : now - line.startAtMs + this.offsetMs;
  }

  private async begin(line: Timeline): Promise<void> {
    const { run, current: audio } = this;
    while (this.wanted(line) === null) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (run !== this.run) return;
    }
    if (audio.readyState < 3) {
      await new Promise((resolve) => audio.addEventListener("canplay", resolve, { once: true }));
      if (run !== this.run) return;
    }
    const wanted = this.wanted(line) ?? 0;
    if (wanted >= line.durationMs) return;
    if (!audio.paused && Math.abs(audio.currentTime * 1000 - wanted) < JUMP_MS) return;
    // Wait at the place where the start will find it; then only `play()` is left to do.
    const from = wanted < -this.lead.start ? 0 : Math.max(0, wanted + JOIN_LEAD_MS);
    audio.pause();
    audio.playbackRate = 1;
    if (Math.abs(audio.currentTime * 1000 - from) > 1) {
      const seeked = new Promise((resolve) => audio.addEventListener("seeked", resolve, { once: true }));
      audio.currentTime = from / 1000;
      await seeked;
      if (run !== this.run) return;
    }
    const waitMs = from - (this.wanted(line) ?? 0) - this.lead.start;
    this.startTimer = setTimeout(() => this.play(audio), Math.max(0, waitMs));
  }

  private play(audio: HTMLAudioElement): void {
    this.startTimer = null;
    this.settle("start");
    void audio.play()?.catch((error: unknown) => {
      // Not every browser makes a `DOMException` an `Error`.
      if ((error as { name?: unknown } | null)?.name === "NotAllowedError") this.onBlocked();
    });
  }

  private settle(learning: "start" | "seek"): void {
    this.samples = [];
    this.correcting = false;
    this.previousError = null;
    this.learning = learning;
    this.settleUntil = performance.now() + SETTLE_MS;
  }

  private sample(): void {
    const { current: audio, line } = this;
    if (line?.playing !== true) return;
    if (this.outgoing !== null) {
      if ((this.wanted(line) ?? 0) > this.outgoing.overlapMs + TAIL_MS) this.endOutgoing();
      else this.applyVolume();
    } else if ((this.wanted(line) ?? 0) >= line.durationMs - line.overlapMs - AHEAD_MS && !audio.paused) {
      this.advance(line);
      if (this.line !== line) return;
    }
    if (audio.paused || audio.ended || audio.seeking || audio.readyState < 3) return;
    if (performance.now() < this.settleUntil) return;
    const wanted = this.wanted(line);
    if (wanted === null || wanted < 0) return;
    this.samples.push(audio.currentTime * 1000 - wanted);
    if (this.samples.length < WINDOW) return;
    const error = estimate(this.samples);
    this.samples = [];
    this.correct(audio, line, error);
  }

  private jump(audio: HTMLAudioElement, line: Timeline): void {
    const to = (this.wanted(line) ?? 0) + this.lead.seek;
    if (to >= line.durationMs) return;
    audio.playbackRate = 1;
    audio.currentTime = Math.max(0, to) / 1000;
    this.settle("seek");
  }

  /** A hidden page may be put to sleep at any moment, and a changed speed would go on without an end. */
  private handleVisibility = (): void => {
    this.current.playbackRate = 1;
    this.samples = [];
    this.correcting = false;
    this.previousError = null;
  };

  private correct(audio: HTMLAudioElement, line: Timeline, error: number): void {
    if (this.learning !== null) {
      this.lead[this.learning] = clamp(this.lead[this.learning] - error * 0.7, MAX_LEAD_MS);
      this.learning = null;
    }
    if (Math.abs(error) > JUMP_MS) {
      this.jump(audio, line);
      return;
    }
    const before = this.previousError;
    this.previousError = error;
    const agree =
      before !== null &&
      Math.sign(before) === Math.sign(error) &&
      Math.min(Math.abs(before), Math.abs(error)) >= DEADBAND_MS;
    if (!this.correcting && !agree) return;
    this.correcting = Math.abs(error) > GOAL_MS;
    const fast = Math.abs(error) > FINE_BELOW_MS && document.visibilityState === "visible";
    audio.playbackRate = this.correcting ? 1 - clamp(error / 1000, fast ? FAST : FINE) : 1;
  }

  /** The next track begins without waiting for the server, which announces the same a moment later. */
  private handleEnded = (event: Event): void => {
    if (event.currentTarget !== this.current) {
      this.endOutgoing();
      return;
    }
    const next = this.line === null ? null : following(this.line);
    if (next !== null) this.set(next);
  };
}
