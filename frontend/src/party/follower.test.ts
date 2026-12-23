import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerClock } from "./clock";
import { estimate, Follower, type Timeline } from "./follower";

/** Plays in the fake time of the test; `lateMs` is how long `play()` takes until something is heard. */
class FakeAudio extends EventTarget {
  src = "";
  preload = "";
  volume = 1;
  preservesPitch = true;
  paused = true;
  ended = false;
  seeking = false;
  readyState = 4;
  refuse = false;
  lateMs = 0;
  plays = 0;
  private rate = 1;
  private from = 0;
  private at = 0;

  get playbackRate() {
    return this.rate;
  }
  set playbackRate(rate: number) {
    this.mark(this.currentTime);
    this.rate = rate;
  }
  get currentTime() {
    if (this.paused) return this.from;
    return this.from + (Math.max(0, performance.now() - this.at) / 1000) * this.rate;
  }
  set currentTime(value: number) {
    this.mark(value);
    setTimeout(() => this.dispatchEvent(new Event("seeked")), 1);
  }
  private mark(value: number) {
    this.from = value;
    this.at = performance.now();
  }
  play(): Promise<void> {
    this.plays += 1;
    if (this.refuse) return Promise.reject(new DOMException("tap first", "NotAllowedError"));
    if (this.paused) {
      this.paused = false;
      this.at = performance.now() + this.lateMs;
    }
    return Promise.resolve();
  }
  pause() {
    this.mark(this.currentTime);
    this.paused = true;
  }
  load() {}
  removeAttribute() {
    this.src = "";
  }
}

const SERVER_AHEAD = 50_000;
const clock = { now: () => performance.now() + SERVER_AHEAD };

let audios: FakeAudio[];
let blocked: ReturnType<typeof vi.fn<() => void>>;

function follower(single = false): Follower {
  return new Follower(
    clock,
    blocked,
    () => {
      const audio = new FakeAudio();
      audios.push(audio);
      return audio as unknown as HTMLAudioElement;
    },
    single,
  );
}

function line(overrides: Partial<Timeline> = {}): Timeline {
  return {
    entryId: 1,
    url: "/a",
    durationMs: 200_000,
    playing: true,
    startAtMs: clock.now() + 600,
    overlapMs: 0,
    gainDb: null,
    next: { entryId: 2, url: "/b", gainDb: null },
    ...overrides,
  };
}

/** How far the sound is ahead of the timeline. */
function error(audio: FakeAudio, { startAtMs }: Timeline): number {
  return audio.currentTime * 1000 - (clock.now() - startAtMs);
}

const sounding = () => audios.filter((audio) => !audio.paused);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"] });
  audios = [];
  blocked = vi.fn<() => void>();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("follower", () => {
  it("starts at the common moment", async () => {
    const speaker = follower();
    const timeline = line();
    speaker.set(timeline);
    await vi.advanceTimersByTimeAsync(500);
    expect(sounding()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2000);
    const [audio] = sounding();
    expect(audio?.src).toBe("/a");
    expect(Math.abs(error(audio!, timeline))).toBeLessThan(45);
  });

  it("joins in the middle and gets in time with small changes of the speed", async () => {
    const speaker = follower();
    const timeline = line({ startAtMs: clock.now() - 60_000 });
    speaker.set(timeline);
    await vi.advanceTimersByTimeAsync(300);
    const [audio] = sounding();
    audio!.playbackRate = 1;
    expect(audio!.currentTime).toBeGreaterThan(60);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(Math.abs(error(audio!, timeline))).toBeLessThan(7);
  });

  it("jumps when it is far away, and learns how long a start takes", async () => {
    const speaker = follower();
    audios.forEach((audio) => (audio.lateMs = 400));
    const timeline = line();
    speaker.set(timeline);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(Math.abs(error(sounding()[0]!, timeline))).toBeLessThan(20);
    speaker.set({ ...timeline, playing: false });
    const again = line({ startAtMs: clock.now() - 20_000 });
    speaker.set(again);
    await vi.advanceTimersByTimeAsync(900);
    expect(Math.abs(error(sounding()[0]!, again))).toBeLessThan(150);
  });

  it("plays earlier with an offset", async () => {
    const speaker = follower();
    speaker.setOffset(200);
    const timeline = line({ startAtMs: clock.now() - 5000 });
    speaker.set(timeline);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(error(sounding()[0]!, timeline)).toBeCloseTo(200, -1);
  });

  it("follows the slider at once, but only where it rests", async () => {
    const speaker = follower();
    const timeline = line({ startAtMs: clock.now() - 5000 });
    speaker.set(timeline);
    await vi.advanceTimersByTimeAsync(8000);
    const [audio] = sounding();
    const jumps = vi.spyOn(audio!, "currentTime", "set");
    for (let offset = 5; offset <= 100; offset += 5) speaker.setOffset(offset);
    await vi.advanceTimersByTimeAsync(400);
    expect(jumps).toHaveBeenCalledTimes(1);
    expect(error(audio!, timeline)).toBeGreaterThan(40);
    await vi.advanceTimersByTimeAsync(8000);
    expect(Math.abs(error(audio!, timeline) - 100)).toBeLessThan(8);
  });

  it("does not run away while the page sleeps in the middle of a correction", async () => {
    let asleep = false;
    const timer = globalThis.setInterval;
    vi.stubGlobal("setInterval", (run: () => void, ms: number) => timer(() => void (asleep || run()), ms));
    const visibility = vi.spyOn(document, "visibilityState", "get");
    const show = (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
    };
    const party = follower();
    const now = line({ startAtMs: clock.now() - 60_000 });
    party.set(now);
    await vi.advanceTimersByTimeAsync(3000);
    const audio = sounding()[0]!;
    audio.currentTime -= 0.12;
    await vi.advanceTimersByTimeAsync(1300);
    expect(audio.playbackRate).toBeGreaterThan(1);

    show("hidden");
    asleep = true;
    await vi.advanceTimersByTimeAsync(50_000);
    expect(Math.abs(error(audio, now))).toBeLessThan(150);
    const before = audio.currentTime;
    asleep = false;
    show("visible");
    await vi.advanceTimersByTimeAsync(5000);
    expect(audio.currentTime - before).toBeGreaterThan(4.9);
    expect(Math.abs(error(audio, now))).toBeLessThan(40);
    party.stop();
    visibility.mockRestore();
    vi.unstubAllGlobals();
  });

  it("loads the track while the party is paused", () => {
    follower().set(line({ playing: false }));
    expect(audios.map((audio) => audio.src)).toEqual(["/a", "/b"]);
    expect(sounding()).toHaveLength(0);
  });

  it("goes on with the next track before the server says so", async () => {
    const speaker = follower();
    const timeline = line({ durationMs: 10_000, startAtMs: clock.now() });
    speaker.set(timeline);
    await vi.advanceTimersByTimeAsync(10_000);
    const [first] = sounding();
    first!.dispatchEvent(new Event("ended"));
    const announced = line({ entryId: 2, url: "/b", startAtMs: timeline.startAtMs + 10_000, next: null });
    await vi.advanceTimersByTimeAsync(300);
    const [second] = sounding();
    expect([sounding().length, second?.src, second?.plays]).toEqual([1, "/b", 1]);
    speaker.set(announced);
    await vi.advanceTimersByTimeAsync(3000);
    expect(second?.plays).toBe(1);
    expect(Math.abs(error(second!, announced))).toBeLessThan(30);
  });

  /** Two seconds before `line` ends or fades, with the element that plays it and the one of the next track. */
  async function nearEnd(speaker: Follower, overrides: Partial<Timeline> = {}) {
    const timeline = line({ durationMs: 60_000, startAtMs: clock.now() - 40_000, ...overrides });
    speaker.set(timeline);
    await vi.advanceTimersByTimeAsync(18_000 - timeline.overlapMs);
    const [old] = sounding();
    return { timeline, old: old!, next: audios.find((audio) => audio !== old)! };
  }

  it("starts the next track in time, without a gap and without waiting for the end", async () => {
    const speaker = follower();
    audios.forEach((audio) => (audio.lateMs = 40));
    const { timeline, old, next } = await nearEnd(speaker);
    await vi.advanceTimersByTimeAsync(1700);
    expect(next.paused).toBe(true);
    // Something else changed, and the server still names the old track: this must not stop the preparation.
    speaker.set({ ...timeline });
    await vi.advanceTimersByTimeAsync(400);
    expect(next.paused).toBe(false);
    expect(next.volume).toBe(1);
    const announced = line({ entryId: 2, url: "/b", startAtMs: timeline.startAtMs + 60_000, next: { entryId: 3, url: "/c", gainDb: null } });
    expect(Math.abs(error(next, announced))).toBeLessThan(30);
    speaker.set(announced);
    expect([next.plays, old.src]).toEqual([1, "/a"]);
    old.dispatchEvent(new Event("ended"));
    expect([old.paused, old.src]).toEqual([true, "/c"]);
  });

  it("fades from one track into the next", async () => {
    const speaker = follower();
    speaker.setVolume((gainDb) => (gainDb === null ? 1 : 0.5));
    const { old, next } = await nearEnd(speaker, {
      overlapMs: 6000,
      next: { entryId: 2, url: "/b", gainDb: -6 },
    });
    await vi.advanceTimersByTimeAsync(2000 + 3000);
    expect(sounding()).toHaveLength(2);
    expect(old.volume).toBeCloseTo(Math.SQRT1_2, 1);
    expect(next.volume).toBeCloseTo(0.5 * Math.SQRT1_2, 1);
    await vi.advanceTimersByTimeAsync(3600);
    expect(sounding()).toEqual([next]);
    expect(next.volume).toBe(0.5);
  });

  it("a pause or a skip during the fade silences the old track", async () => {
    const speaker = follower();
    const { timeline, next } = await nearEnd(speaker, { overlapMs: 6000 });
    await vi.advanceTimersByTimeAsync(4000);
    expect(sounding()).toHaveLength(2);
    const second = line({ entryId: 2, url: "/b", startAtMs: timeline.startAtMs + 54_000, next: null });
    speaker.set(second);
    expect(sounding()).toHaveLength(2);
    speaker.set({ ...second, playing: false });
    expect(sounding()).toEqual([]);
    expect(next.volume).toBe(1);
  });

  it("begins the same track again with repeat one", async () => {
    const speaker = follower();
    const { timeline } = await nearEnd(speaker, { next: { entryId: 1, url: "/a", gainDb: null } });
    await vi.advanceTimersByTimeAsync(2700);
    const again = { ...timeline, startAtMs: timeline.startAtMs + 60_000 };
    speaker.set(again);
    expect(sounding()).toHaveLength(1);
    expect(Math.abs(error(sounding()[0]!, again))).toBeLessThan(45);
  });

  it("asks for a tap once and plays after it", async () => {
    const speaker = follower();
    audios.forEach((audio) => (audio.refuse = true));
    const timeline = line({ startAtMs: clock.now() });
    speaker.set(timeline);
    await vi.advanceTimersByTimeAsync(1000);
    speaker.set({ ...timeline });
    await vi.advanceTimersByTimeAsync(1000);
    expect(blocked).toHaveBeenCalledTimes(1);
    audios.forEach((audio) => (audio.refuse = false));
    speaker.retry();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sounding()).toHaveLength(1);
  });

  it("needs only one element on iOS and is silent after the end", async () => {
    const speaker = follower(true);
    speaker.unlock(line());
    speaker.set(line());
    await vi.advanceTimersByTimeAsync(1000);
    expect([audios.length, sounding().length]).toEqual([1, 1]);
    speaker.stop();
    expect([sounding().length, audios[0]?.src]).toEqual([0, ""]);
  });

  it("takes the upper end of samples from a clock that moves in steps", () => {
    const steps = Array.from({ length: 30 }, (_, index) => -((index * 17) % 32));
    expect(estimate(steps)).toBeGreaterThan(-5);
  });
});

describe("clock", () => {
  it("trusts the fastest answers and starts again after a restart of the server", async () => {
    let epoch = "one";
    let ahead = 1000;
    let count = 0;
    const server = new ServerClock(async () => {
      count += 1;
      // Every second answer is slow, and only on its way back.
      const now_ms = performance.now() + ahead + 5;
      await new Promise((resolve) => setTimeout(resolve, count % 2 === 0 ? 300 : 10));
      return { epoch, now_ms };
    });
    void server.start();
    expect(server.now()).toBeNull();
    await vi.advanceTimersByTimeAsync(3000);
    expect(server.now()! - performance.now()).toBeCloseTo(1000, 0);
    epoch = "two";
    ahead = -400;
    server.expect("two");
    expect(server.now()).toBeNull();
    await vi.advanceTimersByTimeAsync(3000);
    expect(server.now()! - performance.now()).toBeCloseTo(-400, 0);
    server.stop();
    const before = count;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(count).toBe(before);
  });
});
