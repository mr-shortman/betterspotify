/** In-memory player session behind `mockFetch`, with the rules of `player.py` that clients rely on. */
import type { PlayerChanges, PlayerQueue, PlayerSession, Target, Track } from "../lib/types";
import { mockFetch } from "./render";

export function fakeTrack(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid${String(id).padStart(8, "0")}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 1, name: "Artist" },
    album: null,
    year: null,
    duration_s: 180,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: false,
    cover_color: null,
    gain_db: null,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    liked: false,
    can_delete: false,
    can_make_private: false,
    ...overrides,
  };
}

export function clientTarget(id: string, overrides: Partial<Target> = {}): Target {
  return {
    kind: "client",
    id,
    device_id: `device-${id}`,
    name: `Browser ${id}`,
    type: "desktop",
    volume: 1,
    ...overrides,
  };
}

interface Request {
  path: string;
  body: Record<string, unknown>;
}

export class FakePlayerServer {
  session: PlayerSession = {
    epoch: "epoch",
    seq: 0,
    revision: 0,
    queue_revision: 0,
    index: -1,
    track_id: null,
    context: { type: null, id: null },
    shuffle: false,
    smart_shuffle: false,
    repeat: "off",
    is_playing: false,
    position_ms: 0,
    position_revision: 0,
    duration_ms: null,
    active: null,
    pending: null,
    notice: null,
    notice_name: null,
  };
  queue: number[] = [];
  originalQueue: number[] | null = null;
  queued: number[] = [];
  requests: Request[] = [];
  queueLoads = 0;
  online = true;
  /** Runs before the next PATCH is answered: another device is faster. */
  beforePatch: (() => void) | null = null;
  acceptClaim = true;

  install(): void {
    const json = (init?: RequestInit) => JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const route = (method: string, path: string, handler: (body: Record<string, unknown>) => unknown) =>
      [
        `${method} ${path}`,
        (init?: RequestInit) => {
          if (!this.online) throw new TypeError("network");
          const body = json(init);
          if (method !== "GET") this.requests.push({ path: `${method} ${path}`, body });
          return handler(body);
        },
      ] as const;
    mockFetch(
      Object.fromEntries([
        route("GET", "/api/health", () => ({ status: "ok" })),
        route("GET", "/api/player", () => ({ ...this.session })),
        route("GET", "/api/player/queue", (): PlayerQueue => {
          this.queueLoads += 1;
          return {
            queue_revision: this.session.queue_revision,
            queue: this.queue,
            original_queue: this.originalQueue,
            queued: this.queued,
          };
        }),
        route("GET", "/api/tracks", () => ({
          items: [...new Set([...this.queue, ...(this.originalQueue ?? [])])].map((id) => fakeTrack(id)),
        })),
        route("POST", "/api/player/transfer/t1/accept", () => {
          this.change({}, this.session.pending);
          this.session.pending = null;
          this.session.position_revision = this.session.revision;
          return { ...this.session };
        }),
        route("PATCH", "/api/player", (body) => this.patch(body)),
        route("POST", "/api/player/claim", (body) => this.claim(body)),
        route("POST", "/api/player/transfer", (body) => {
          this.change({}, clientTarget(String(body.id)));
          this.session.position_revision = this.session.revision;
          return { ...this.session };
        }),
        route("POST", "/api/player/progress", (body) => {
          if (this.session.active?.id !== body.client_id) return this.error(409, "not_active");
          return { ...this.session };
        }),
        route("POST", "/api/player/blocked", () => {
          this.change({ is_playing: false });
          this.session.notice = "play_blocked";
          this.session.notice_name = this.session.active?.name ?? null;
          return { ...this.session };
        }),
        route("PUT", "/api/player/volume", () => new Response(null, { status: 204 })),
        route("POST", "/api/player/leave", (body) => {
          if (this.session.active?.id === body.client_id) this.change({ is_playing: false }, null);
          return new Response(null, { status: 204 });
        }),
      ]),
    );
  }

  error(status: number, code: string): Response {
    return new Response(JSON.stringify({ error: { code, message: code } }), { status });
  }

  sent(path: string): Array<Record<string, unknown>> {
    return this.requests.filter((request) => request.path === path).map((request) => request.body);
  }

  /** A change of the session, by the test itself: another device did it. */
  change(changes: PlayerChanges, active: Target | null = this.session.active): PlayerSession {
    const session = this.session;
    const oldTrack = session.track_id;
    const oldIndex = session.index;
    session.revision += 1;
    session.seq += 1;
    session.notice = null;
    session.notice_name = null;
    if (changes.queue !== undefined) {
      this.queue = changes.queue;
      this.queued = changes.queued ?? [];
    }
    if (changes.original_queue !== undefined) this.originalQueue = changes.original_queue;
    if (changes.queue !== undefined || changes.original_queue !== undefined) {
      session.queue_revision = session.revision;
    }
    session.index = changes.index ?? session.index;
    session.context = changes.context ?? session.context;
    session.shuffle = changes.shuffle ?? session.shuffle;
    session.smart_shuffle = changes.smart_shuffle ?? session.smart_shuffle;
    session.repeat = changes.repeat ?? session.repeat;
    session.is_playing = changes.is_playing ?? session.is_playing;
    session.track_id = this.queue[session.index] ?? null;
    session.duration_ms = session.track_id === null ? null : 180000;
    const entryChanged =
      session.track_id !== oldTrack || (changes.queue === undefined && session.index !== oldIndex);
    if (entryChanged || changes.position_ms !== undefined) {
      session.position_ms = changes.position_ms ?? 0;
      session.position_revision = session.revision;
    }
    session.active = active;
    return { ...session };
  }

  patch(body: Record<string, unknown>): unknown {
    const hook = this.beforePatch;
    this.beforePatch = null;
    hook?.();
    const me = String(body.client_id);
    if (body.automatic === true && this.session.active?.id !== me) return this.error(409, "not_active");
    if (body.base_revision !== this.session.revision) return this.error(409, "player_conflict");
    const changes = body.changes as PlayerChanges;
    const activates = changes.is_playing === true && this.session.active === null;
    return this.change(changes, activates ? clientTarget(me) : this.session.active);
  }

  private claim(body: Record<string, unknown>): unknown {
    if (!this.acceptClaim) return { ...this.session };
    const state = body.state as PlayerChanges;
    return this.change(
      { ...state, is_playing: body.is_playing as boolean, position_ms: body.position_ms as number },
      clientTarget(String(body.client_id)),
    );
  }
}
