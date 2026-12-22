/** The clock of the server, estimated like NTP: of several requests the fastest one is the most exact. */
import { api } from "../lib/api";

interface Sample {
  at: number;
  rtt: number;
  offset: number;
}

const BURST = 8;
const BURST_PAUSE_MS = 40;
const REPEAT_MS = 10_000;
/** The clocks of two devices drift apart, so old samples expire. */
const KEEP_MS = 90_000;
const BEST = 3;

export interface ServerTime {
  epoch: string;
  now_ms: number;
}

export class ServerClock {
  private samples: Sample[] = [];
  private epoch: string | null = null;
  private offset: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private run = 0;

  constructor(private readonly fetchTime: () => Promise<ServerTime> = () => api.get<ServerTime>("/api/time")) {}

  /** Resolves when the time is known. */
  async start(): Promise<void> {
    this.stop();
    this.run += 1;
    const { run } = this;
    this.timer = setInterval(() => void this.sample(), REPEAT_MS);
    for (let count = 0; count < BURST && run === this.run; count += 1) {
      await this.sample();
      await new Promise((resolve) => setTimeout(resolve, BURST_PAUSE_MS));
    }
  }

  stop(): void {
    this.run += 1;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** After a restart of the server its clock counts from another beginning. */
  expect(epoch: string): void {
    if (this.epoch === null || this.epoch === epoch) return;
    this.forget();
    if (this.timer !== null) void this.start();
  }

  /** The time of the server in ms, or null while it is not known. */
  now(): number | null {
    return this.offset === null ? null : performance.now() + this.offset;
  }

  private forget(): void {
    this.samples = [];
    this.offset = null;
    this.epoch = null;
  }

  private async sample(): Promise<void> {
    const sent = performance.now();
    let time: ServerTime;
    try {
      time = await this.fetchTime();
    } catch {
      return; // The next one is soon.
    }
    const received = performance.now();
    if (this.epoch !== null && time.epoch !== this.epoch) this.forget();
    this.epoch = time.epoch;
    this.samples.push({ at: received, rtt: received - sent, offset: time.now_ms - (sent + received) / 2 });
    this.samples = this.samples.filter(({ at }) => received - at < KEEP_MS);
    const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, BEST);
    this.offset = best.reduce((sum, { offset }) => sum + offset, 0) / best.length;
  }
}
