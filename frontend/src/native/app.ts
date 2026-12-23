/**
 * The Android app around this page. Before any script runs the app sets `betterspotifyApp`, and Chromium
 * offers `betterspotifyBridge` for messages; both exist only in the main frame of the server's own origin. In a browser,
 * and in an app that speaks no common version of the protocol, `nativeApp` is null and the page plays by itself.
 * The other half is `android/app/src/main/kotlin/app/betterspotify/web/Protocol.kt`.
 */
import type { RepeatMode, Track } from "../lib/types";

/** Versions of the protocol this page speaks; what a new version is for stands in `Protocol.kt`. */
export const PROTOCOLS: readonly number[] = [1];

export interface AppConfig {
  protocols: number[];
  /** What the app can do beyond the protocol; missing in older versions. */
  features?: string[];
  appVersion: string;
  /** One per process of the app, so that it stays the same device when the page loads again. */
  clientId: string;
  deviceName: string;
}

/** A track with everything the app needs without this page. */
export interface AppTrack {
  id: number;
  youtubeId: string;
  title: string;
  artist: string;
  album: string | null;
  durationMs: number;
  gainDb: number | null;
  hasCover: boolean;
  ready: boolean;
}

export function toAppTrack(track: Track): AppTrack {
  return {
    id: track.id,
    youtubeId: track.youtube_id,
    title: track.title,
    artist: track.artist.name,
    album: track.album?.title ?? null,
    durationMs: (track.duration_s ?? 0) * 1000,
    gainDb: track.gain_db,
    hasCover: track.has_cover,
    ready: track.status === "ready",
  };
}

/** What the page knows about the session on the server (`player/session.ts`). */
export interface Handover {
  revision: number;
  positionRevision: number;
  queueRevision: number | null;
  originalQueue: number[] | null;
  /** Positions of what the user queued. An app that does not know this field forgets which tracks those are. */
  queued: number[];
  context: { type: string | null; id: number | null };
  shuffle: boolean;
  clean: boolean;
  actionAgeMs: number;
  /** This device is a speaker of a party, and the app follows that instead of the session. */
  party?: boolean;
  /** Only in a party: how much earlier this device has to play. */
  offsetMs?: number;
}

export type PageMessage =
  | { type: "hello"; protocol: number }
  | { type: "registration"; query: string }
  | {
      type: "player";
      seq: number;
      /** Missing: the queue is the one the app has. */
      queue?: AppTrack[];
      index: number;
      playing: boolean;
      /** Missing: play on where it is. */
      positionMs?: number;
      repeat: RepeatMode;
      volume: number;
      normalize: boolean;
      /** 0 is off. An app that does not know this field changes tracks without a crossfade. */
      crossfadeMs: number;
      takeover: boolean;
      /** The queue is the one of a party: the server counts its plays. */
      party?: boolean;
    }
  | { type: "release"; seq: number }
  | { type: "handover"; session: Handover }
  | { type: "leave" }
  | { type: "theme"; light: boolean }
  /** With `on` the app uses no network either. The plays it counts belong to the user. */
  | { type: "offline_mode"; on: boolean; userId: number }
  | { type: "change_server" };

export interface AppRequests {
  offline_read: { fields: object; answer: { state: string | null; stored: Record<string, number>; freeBytes: number } };
  offline_write: { fields: { state: string }; answer: null };
  offline_delete: { fields: { youtubeId: string }; answer: null };
  offline_clear: { fields: object; answer: null };
  offline_download: {
    fields: { tracks: { id: number; youtubeId: string; hasCover: boolean }[] };
    answer: DownloadStatus;
  };
}

export type DownloadStatus = "idle" | "syncing" | "paused" | "full";

export interface AppPlayerState {
  index: number;
  trackId: number | null;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  waiting: boolean;
}

/** `ack` is the `seq` of the last `player` or `release` the app had seen. */
type Acknowledged = AppPlayerState & { ack: number };

/** The page is in charge again. */
export type TakeBack = Acknowledged & {
  volume: number;
  /** The server does not know everything that happened. */
  unsent: boolean;
  downloads: DownloadStatus;
};

export interface AppEvents {
  welcome: TakeBack;
  resume: TakeBack;
  /** The window is hidden: the app keeps the session with the server from now on. */
  suspend: object;
  player: Acknowledged & { cause: "page" | "session" | "user" | "auto"; jumped: boolean; failed: boolean; interruption?: "short" | "lost" | null };
  tick: Acknowledged;
  back: object;
  offline_saved: { youtubeId: string; bytes: number };
  offline_missing: { youtubeId: string };
  offline_status: { status: DownloadStatus };
}

/** The object Chromium injects for `WebViewCompat.addWebMessageListener`. */
export interface AppPort {
  postMessage(message: string): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

type Handler<K extends keyof AppEvents> = (event: AppEvents[K]) => void;

export class NativeApp {
  /** The answer to `hello`; null until it arrives. */
  welcome: TakeBack | null = null;
  suspended = false;
  private readonly handlers = new Map<string, Set<(event: never) => void>>();
  private readonly waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  private lastRequest = 0;

  constructor(
    readonly config: AppConfig,
    private readonly port: AppPort,
    protocol: number,
  ) {
    port.onmessage = (event) => this.receive(String(event.data));
    this.send({ type: "hello", protocol });
  }

  send(message: PageMessage): void {
    this.port.postMessage(JSON.stringify(message));
  }

  request<K extends keyof AppRequests>(type: K, fields: AppRequests[K]["fields"]): Promise<AppRequests[K]["answer"]> {
    this.lastRequest += 1;
    const id = this.lastRequest;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.port.postMessage(JSON.stringify({ type, id, ...fields }));
    });
  }

  on<K extends keyof AppEvents>(type: K, handler: Handler<K>): () => void {
    const list = this.handlers.get(type) ?? new Set();
    this.handlers.set(type, list);
    list.add(handler);
    return () => list.delete(handler);
  }

  private receive(text: string): void {
    const event = JSON.parse(text) as { type: string; id?: number; ok?: boolean; value?: unknown };
    if (event.type === "result") {
      const request = this.waiting.get(event.id ?? -1);
      this.waiting.delete(event.id ?? -1);
      if (event.ok) request?.resolve(event.value as never);
      else request?.reject(new Error("The app could not do this"));
      return;
    }
    if (event.type === "welcome") this.welcome = event as unknown as TakeBack;
    if (event.type === "suspend") this.suspended = true;
    if (event.type === "resume") this.suspended = false;
    for (const handler of this.handlers.get(event.type) ?? []) handler(event as never);
  }
}

interface AppWindow {
  betterspotifyApp?: AppConfig;
  betterspotifyBridge?: AppPort;
}

export function connectApp(window: AppWindow): NativeApp | null {
  const { betterspotifyApp: config, betterspotifyBridge: port } = window;
  if (config === undefined || port === undefined) return null;
  const common = PROTOCOLS.filter((version) => config.protocols.includes(version));
  return common.length === 0 ? null : new NativeApp(config, port, Math.max(...common));
}

export const nativeApp: NativeApp | null = typeof window === "undefined" ? null : connectApp(window as AppWindow);

/** The page runs in an app that is too old or too new for it. */
export const appMismatch: boolean =
  nativeApp === null && typeof window !== "undefined" && (window as AppWindow).betterspotifyApp !== undefined;
