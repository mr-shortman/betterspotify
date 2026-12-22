/**
 * The event stream of this page (SPEC §5.4). An `EventSource` says nothing when its connection dies without an
 * error, which is what happens to a phone that slept or changed its network. So this class watches for silence,
 * answers the pings of the server and checks the stream at every sign that the page came back.
 */
import { clientId } from "../lib/clientId";
import { checkConnection } from "../lib/connection";
import type { AliveAnswer } from "../lib/types";

/** The server pings every 20 s. */
export const SILENCE_MS = 40_000;
const WATCH_MS = 5000;
const ANSWER_TIMEOUT_MS = 5000;
/** An event may arrive a moment later than the answer that already counts it. */
const CATCH_UP_MS = 1000;
const WAKE_PAUSE_MS = 1000;
const CONNECT_TIMEOUT_MS = 2000;
const REOPEN_MS = [1000, 2000, 5000, 10_000, 15_000];
const ERRORS_BEFORE_LOGIN_CHECK = 3;

const CONNECTING = 0;
const CLOSED = 2;

const EVENT_TYPES = [
  "sync",
  "ping",
  "changed",
  "job",
  "job_item",
  "track",
  "spotify_import",
  "spotify_import_track",
  "player",
  "player_volume",
  "transfer_request",
] as const;

export type StreamEventType = (typeof EVENT_TYPES)[number];

export interface StreamHandlers {
  /** `id` is `topic:version` when the event belongs to a topic. */
  onEvent: (type: StreamEventType, data: unknown, id: string) => void;
  /** Whether the page has everything the server knows. */
  isCurrent: (answer: AliveAnswer) => boolean;
  /** The login may be gone. */
  onLoginDoubt: () => void;
}

export class ServerStream {
  private source: EventSource | null = null;
  private streamId: string | null = null;
  /** Wall clock: other clocks may stand still while the device sleeps. */
  private lastEventAt = 0;
  private openedAt = 0;
  private lastWakeAt = -Infinity;
  private errors = 0;
  private reopenTimer: ReturnType<typeof setTimeout> | null = null;
  private watchTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly url: string,
    private readonly handlers: StreamHandlers,
  ) {}

  start(): void {
    this.open();
    this.watchTimer = setInterval(() => {
      if (this.reopenTimer === null && this.silent()) this.open();
    }, WATCH_MS);
  }

  stop(): void {
    this.close();
    if (this.watchTimer !== null) clearInterval(this.watchTimer);
    this.watchTimer = null;
  }

  /** The page is visible again, has the focus or got another network: is the stream still alive? */
  wake(): void {
    if (this.watchTimer === null) return;
    const now = Date.now();
    if (now - this.lastWakeAt < WAKE_PAUSE_MS) return;
    this.lastWakeAt = now;
    const connecting = this.source?.readyState === CONNECTING;
    if (this.source === null || this.silent() || (connecting && now - this.openedAt > CONNECT_TIMEOUT_MS)) {
      this.open();
    } else {
      void this.answer();
    }
  }

  /** Connect again; the first event is the complete current state. */
  open(): void {
    this.close();
    const source = new EventSource(this.url);
    this.source = source;
    this.lastEventAt = this.openedAt = Date.now();
    for (const type of EVENT_TYPES) {
      source.addEventListener(type, (event) => {
        if (this.source === source) this.receive(type, event);
      });
    }
    source.addEventListener("error", () => {
      if (this.source === source) this.failed(source);
    });
  }

  private close(): void {
    this.source?.close();
    this.source = null;
    this.streamId = null;
    if (this.reopenTimer !== null) clearTimeout(this.reopenTimer);
    this.reopenTimer = null;
  }

  private silent(): boolean {
    return Date.now() - this.lastEventAt > SILENCE_MS;
  }

  private receive(type: StreamEventType, event: Event): void {
    this.errors = 0;
    this.lastEventAt = Date.now();
    if (!(event instanceof MessageEvent)) return;
    let data: unknown;
    try {
      data = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (type === "sync") this.streamId = (data as { stream_id: string }).stream_id;
    this.handlers.onEvent(type, data, event.lastEventId);
    if (type === "ping") void this.answer();
  }

  private failed(source: EventSource): void {
    this.streamId = null;
    void checkConnection();
    this.errors += 1;
    if (this.errors % ERRORS_BEFORE_LOGIN_CHECK === 0) this.handlers.onLoginDoubt();
    // The browser connects again by itself, except after an error page (a proxy while the server restarts).
    if (source.readyState === CLOSED) this.reopenLater();
  }

  private reopenLater(): void {
    if (this.reopenTimer !== null) return;
    const delay = REOPEN_MS[Math.min(this.errors, REOPEN_MS.length) - 1] ?? REOPEN_MS[0]!;
    this.reopenTimer = setTimeout(
      () => {
        this.reopenTimer = null;
        this.open();
      },
      delay * (0.8 + 0.4 * Math.random()),
    );
  }

  /** Tell the server that this page runs, and find out whether it missed something. */
  private async answer(): Promise<void> {
    const { source, streamId } = this;
    if (source === null || streamId === null) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), ANSWER_TIMEOUT_MS);
    let response: Response | null = null;
    let answer: AliveAnswer | null = null;
    try {
      response = await fetch("/api/events/alive", {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-Client-Id": clientId, "Content-Type": "application/json" },
        body: JSON.stringify({ stream_id: streamId }),
        signal: controller.signal,
      });
      if (response.ok) answer = (await response.json()) as AliveAnswer;
    } catch {
      // Not reachable: handled like an error page below.
    } finally {
      clearTimeout(timeout);
    }
    if (this.source !== source || this.streamId !== streamId) return;
    if (response?.status === 401) {
      this.handlers.onLoginDoubt();
      return;
    }
    if (response === null || response.status >= 500) {
      this.errors += 1;
      void checkConnection();
      this.close();
      this.reopenLater();
      return;
    }
    if (response.status === 410) {
      this.open();
      return;
    }
    if (answer === null || this.handlers.isCurrent(answer)) return;
    const seen = answer;
    setTimeout(() => {
      if (this.source === source && !this.handlers.isCurrent(seen)) this.open();
    }, CATCH_UP_MS);
  }
}
