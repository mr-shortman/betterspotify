/**
 * Makes this page a speaker of a party: plays what the timeline of the server says, at the time it says. It never
 * writes to the player store; the server decides what plays. `AudioEngine` is for the own session and rests meanwhile.
 */
import { isIos } from "../lib/platform";
import type { ServerClock } from "./clock";

/** While playing, position 0 of the track is heard at the server time `startAtMs`. */
export interface Timeline {
  entryId: number;
  url: string;
  durationMs: number;
  playing: boolean;
  startAtMs: number;
  next: { entryId: number; url: string } | null;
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
    if (this.offsetTimer !== null) clearTimeout(this.offsetTimer);
    this.offsetTimer = null;
    for (const element of this.elements()) {
      element.removeAttribute("src");
      element.load();
    }
  }

  setVolume(volume: number): void {
    for (const element of this.elements()) element.volume = volume;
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
    this.line = line;
    const same =
      before !== null &&
      line !== null &&
      before.entryId === line.entryId &&
      before.url === line.url &&
      before.playing === line.playing &&
      Math.abs(before.startAtMs - line.startAtMs) < 1;
    if (line !== null) this.enter(line);
    // Also when the browser refused it: only a tap helps then.
    if (same && line.playing) return;
    this.cancelStart();
    if (line === null || !line.playing) {
      this.current.pause();
      return;
    }
    this.sampleTimer ??= setInterval(() => this.sample(), SAMPLE_MS);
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
    if (this.spare !== null && line.next !== null && !this.spare.src.endsWith(line.next.url)) {
      if (line.next.url !== line.url) this.spare.src = line.next.url;
    }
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
    if (line?.playing !== true || audio.paused || audio.ended || audio.seeking || audio.readyState < 3) return;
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
    audio.playbackRate = this.correcting
      ? 1 - clamp(error / 1000, Math.abs(error) > FINE_BELOW_MS ? FAST : FINE)
      : 1;
  }

  /** The next track begins without waiting for the server, which announces the same a moment later. */
  private handleEnded = (event: Event): void => {
    const { line } = this;
    if (event.currentTarget !== this.current || line?.playing !== true || line.next === null) return;
    this.set({
      ...line,
      entryId: line.next.entryId,
      url: line.next.url,
      startAtMs: line.startAtMs + line.durationMs,
      durationMs: Infinity,
      next: null,
    });
  };
}
