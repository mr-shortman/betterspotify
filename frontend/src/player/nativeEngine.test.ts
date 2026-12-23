import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectApp, type AppPort, type NativeApp } from "../native/app";
import { handleBack } from "../native/back";
import { clientId } from "../lib/clientId";
import { clientTarget, FakePlayerServer, fakeTrack } from "../test/fakePlayerServer";
import type { Party } from "../lib/types";
import { NativeEngine } from "./nativeEngine";
import { useCrossfade } from "./crossfade";
import { useNormalization } from "./normalization";
import { usePanels } from "./panelStore";
import { playerSync } from "./session";
import { partySync, useParty } from "../party/sync";
import { resetPlayer, setPartyActions, usePlayer, type PartyActions } from "./store";

type Message = Record<string, unknown> & { type: string };

const examples = (
  JSON.parse(readFileSync(resolve(process.cwd(), "../shared/app-messages.json"), "utf-8")) as { page: Message[] }
).page;

class FakePort implements AppPort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  sent: Message[] = [];
  lastSeq = 0;

  postMessage(message: string): void {
    const parsed = JSON.parse(message) as Message;
    if (typeof parsed.seq === "number") this.lastSeq = parsed.seq;
    this.sent.push(parsed);
  }

  emit(type: string, fields: object = {}): void {
    const event = { ack: this.lastSeq, ...fields, type };
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(event) }));
  }

  /** Messages since the last call. */
  take(): Message[] {
    return this.sent.splice(0);
  }
}

const config = { protocols: [1], appVersion: "1.0.0", clientId: "app", deviceName: "Pixel" };
const idle = {
  index: -1, trackId: null, playing: false, positionMs: 0, durationMs: 0, waiting: false,
  volume: 1, unsent: false, downloads: "idle",
};
const tracks = [1, 2, 3].map((id) => fakeTrack(id));
const context = { type: "tracks" as const, id: null };

let port: FakePort;
let app: NativeApp;
let engine: NativeEngine;

function state(index: number, playing: boolean, positionMs = 0, fields: object = {}) {
  return { index, trackId: index + 1, playing, positionMs, durationMs: 180_000, waiting: false, ...fields };
}

beforeEach(() => {
  resetPlayer();
  useNormalization.setState({ enabled: false });
  useCrossfade.setState({ seconds: 0 });
  port = new FakePort();
  app = connectApp({ betterspotifyApp: config, betterspotifyBridge: port }) as NativeApp;
  engine = new NativeEngine(app);
});

afterEach(() => {
  engine.stop();
  playerSync.stop();
  vi.unstubAllGlobals();
});

function welcome(fields: object = {}) {
  engine.start();
  port.emit("welcome", { ...idle, ...fields });
  port.take();
}

describe("connectApp", () => {
  it("greets with the common protocol", () => {
    expect(port.sent).toEqual([{ type: "hello", protocol: 1 }]);
  });

  it("is nothing in a browser and without a common protocol", () => {
    expect(connectApp({})).toBeNull();
    expect(connectApp({ betterspotifyApp: { ...config, protocols: [99] }, betterspotifyBridge: port })).toBeNull();
  });
});

describe("NativeEngine to the app", () => {
  it("sends the whole queue and only once", () => {
    welcome();
    usePlayer.getState().playContext(tracks, 1, context);
    const [first, ...rest] = port.take();
    expect(rest).toEqual([]);
    expect(first).toMatchObject({ type: "player", index: 1, playing: true, positionMs: 0, takeover: false });
    expect((first?.queue as { id: number }[]).map(({ id }) => id)).toEqual([1, 2, 3]);

    usePlayer.getState().pause();
    const [second] = port.take();
    expect(second).toMatchObject({ index: 1, playing: false });
    expect(second).not.toHaveProperty("queue");
    expect(second).not.toHaveProperty("positionMs");
  });

  it("waits for the welcome and does not touch a player that already plays", () => {
    engine.start();
    usePlayer.setState({ queue: tracks, index: 0 });
    expect(port.take().filter(({ type }) => type === "player")).toEqual([]);
  });

  it("sends seeks, volume, repeat, normalization and crossfade", () => {
    welcome();
    usePlayer.getState().playContext(tracks, 0, context);
    port.take();
    usePlayer.getState().seek(60_000);
    usePlayer.getState().setVolume(0.5);
    usePlayer.getState().cycleRepeat();
    useNormalization.setState({ enabled: true });
    useCrossfade.setState({ seconds: 5 });
    const sent = port.take();
    expect(sent[0]).toMatchObject({ positionMs: 60_000 });
    expect(sent[1]).toMatchObject({ volume: 0.5 });
    expect(sent[2]).toMatchObject({ repeat: "all" });
    expect(sent[3]).toMatchObject({ normalize: true, crossfadeMs: 0 });
    expect(sent[4]).toMatchObject({ crossfadeMs: 5000 });
    expect(sent.slice(1).some((message) => "positionMs" in message)).toBe(false);
    expect(usePlayer.getState().seekRequest).toBeNull();
  });

  it("does not send the queue again for a like, but for a new order", () => {
    welcome();
    usePlayer.getState().playContext(tracks, 0, context);
    port.take();
    usePlayer.getState().updateLiked(2, true);
    expect(port.take()).toEqual([]);
    usePlayer.getState().moveInQueue(2, 1);
    const [message] = port.take();
    expect((message?.queue as { id: number }[]).map(({ id }) => id)).toEqual([1, 3, 2]);
    expect(message).not.toHaveProperty("positionMs");
  });

  it("lets go while another device plays and says that the track is taken over afterwards", () => {
    welcome();
    usePlayer.getState().playContext(tracks, 0, context);
    port.take();
    usePlayer.setState({ role: "remote" });
    usePlayer.getState().setPosition(5000);
    expect(port.take().map(({ type }) => type)).toEqual(["release"]);
    usePlayer.setState({ role: "local", seekRequest: 40_000 });
    expect(port.take()).toMatchObject([{ type: "player", index: 0, positionMs: 40_000, takeover: true }]);
  });

  it("only sends fields the app knows (shared/app-messages.json)", () => {
    welcome();
    usePlayer.getState().playContext(tracks, 0, context);
    usePlayer.getState().pause();
    port.emit("suspend");
    app.send({ type: "theme", light: true });
    void app.request("offline_read", {});
    for (const message of port.take()) {
      const known = new Set(examples.filter(({ type }) => type === message.type).flatMap(Object.keys));
      expect(known.size, message.type).toBeGreaterThan(0);
      for (const key of Object.keys(message)) expect(known, `${message.type}.${key}`).toContain(key);
    }
  });
});

describe("NativeEngine from the app", () => {
  beforeEach(() => {
    welcome();
    usePlayer.getState().playContext(tracks, 0, context);
    port.take();
  });

  it("follows a track change without sending it back", () => {
    port.emit("player", { cause: "auto", jumped: false, failed: false, ...state(1, true) });
    expect(usePlayer.getState()).toMatchObject({ index: 1, isPlaying: true, positionMs: 0, durationMs: 180_000 });
    expect(port.take()).toEqual([]);
  });

  it("drops what was queued when the app goes round and sends the shorter queue", () => {
    welcome();
    usePlayer.getState().playContext(tracks.slice(0, 1), 0, context);
    usePlayer.getState().addToQueue([fakeTrack(2)]);
    usePlayer.getState().cycleRepeat();
    usePlayer.getState().next();
    port.take();
    port.emit("player", { ...state(0, true), cause: "auto", jumped: false, failed: false });
    expect(usePlayer.getState()).toMatchObject({ index: 0, isPlaying: true });
    const [message, ...rest] = port.take();
    expect(rest).toEqual([]);
    expect((message?.queue as { id: number }[]).map(({ id }) => id)).toEqual([1]);
    expect(message).not.toHaveProperty("positionMs");
  });

  it("follows the buttons of the notification", () => {
    port.emit("player", { cause: "user", jumped: false, failed: false, ...state(0, false, 12_000) });
    expect(usePlayer.getState()).toMatchObject({ isPlaying: false, positionMs: 12_000 });
    port.emit("player", { cause: "user", jumped: true, failed: false, ...state(0, false, 90_000) });
    expect(usePlayer.getState()).toMatchObject({ positionMs: 90_000, seekRequest: null });
    expect(port.take()).toEqual([]);
  });

  it("drops what the app said before it saw the last message", () => {
    const old = port.lastSeq;
    usePlayer.getState().next();
    port.take();
    port.emit("tick", { ...state(0, true, 100_000), ack: old });
    port.emit("player", { cause: "auto", jumped: false, failed: false, ...state(0, true, 100_000), ack: old });
    expect(usePlayer.getState()).toMatchObject({ index: 1, positionMs: 0 });
  });

  it("shows position, waiting and failure", () => {
    port.emit("tick", state(0, true, 1500));
    expect(usePlayer.getState().positionMs).toBe(1500);
    port.emit("player", { cause: "auto", jumped: false, failed: false, ...state(0, true, 1500, { waiting: true }) });
    expect(usePlayer.getState().waitingForNetwork).toBe(true);
    port.emit("player", { cause: "auto", jumped: false, failed: true, ...state(0, false, 1500) });
    expect(usePlayer.getState()).toMatchObject({ isPlaying: false, waitingForNetwork: false });
    expect(usePlayer.getState().notice?.code).toBe("tracks_failed");
  });
});

describe("NativeEngine and the session", () => {
  let server: FakePlayerServer;

  beforeEach(() => {
    server = new FakePlayerServer();
    server.install();
    server.queue = [1, 2, 3];
    server.session = {
      ...server.session, revision: 3, queue_revision: 1, position_revision: 2, index: 0, track_id: 1,
      active: clientTarget(clientId), is_playing: true, position_ms: 30_000,
    };
  });

  it("opens on music that already plays without a jump", async () => {
    welcome(state(0, true, 31_000));
    playerSync.start(1);
    await vi.waitFor(() => expect(usePlayer.getState().queue).toHaveLength(3));
    const sent = port.take().filter(({ type }) => type === "player");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ index: 0, playing: true });
    expect(sent[0]).not.toHaveProperty("positionMs");
  });

  it("stays silent while it sleeps and shows what the app did afterwards", async () => {
    welcome();
    playerSync.start(1);
    await vi.waitFor(() => expect(usePlayer.getState().isPlaying).toBe(true));
    await vi.waitFor(() => expect(server.requests.some(({ path }) => path.endsWith("/progress"))).toBe(true));
    await new Promise((done) => setTimeout(done, 0));
    port.take();

    port.emit("suspend");
    expect(port.take()).toMatchObject([{ type: "handover", session: { revision: 3, clean: true } }]);
    const before = server.requests.length;
    playerSync.receive({ ...server.session, seq: 90, revision: 4, is_playing: false });
    await playerSync.report();
    expect(usePlayer.getState().isPlaying).toBe(true);
    expect(server.requests).toHaveLength(before);

    // The app went on to the second track and told the server.
    server.session = {
      ...server.session, seq: 99, revision: 5, position_revision: 5, index: 1, track_id: 2, position_ms: 8000,
    };
    port.emit("resume", { ...idle, ...state(1, true, 9000) });
    expect(usePlayer.getState()).toMatchObject({ index: 1, isPlaying: true, positionMs: 9000 });
    await playerSync.load();
    await new Promise((done) => setTimeout(done, 0));
    expect(port.take().filter(({ type }) => type === "player" || type === "release")).toEqual([]);
    expect(server.requests.filter(({ path }) => path.endsWith("/claim"))).toEqual([]);
  });

  it("claims the session when the app could not reach the server", async () => {
    welcome();
    playerSync.start(1);
    await vi.waitFor(() => expect(usePlayer.getState().isPlaying).toBe(true));
    await new Promise((done) => setTimeout(done, 0));
    port.emit("suspend");
    server.session = { ...server.session, seq: 50, revision: 4, active: null, is_playing: false };
    port.emit("resume", { ...idle, ...state(2, true, 4000), unsent: true });
    await vi.waitFor(() => expect(server.requests.some(({ path }) => path.endsWith("/claim"))).toBe(true));
    const claim = server.requests.find(({ path }) => path.endsWith("/claim"));
    expect(claim?.body).toMatchObject({ is_playing: true, state: { index: 2 } });
  });
});

describe("handleBack", () => {
  afterEach(() => usePanels.setState({ panel: null, fullOpen: false }));

  it("closes what is open before it goes back", () => {
    const keys: string[] = [];
    const listener = (event: KeyboardEvent) => keys.push(event.key);
    window.addEventListener("keydown", listener);
    usePanels.setState({ fullOpen: true });
    port.take();
    handleBack(app);
    window.removeEventListener("keydown", listener);
    expect(keys).toEqual(["Escape"]);
    expect(port.take()).toEqual([]);
  });

  it("leaves the app on the first page", () => {
    port.take();
    handleBack(app);
    expect(port.take()).toEqual([{ type: "leave" }]);
  });
});

describe("NativeEngine in a party", () => {
  let wanted: number;
  const actions = {
    play: vi.fn(),
    pause: vi.fn(),
    next: vi.fn(),
    seek: vi.fn(),
    playFromQueue: vi.fn(),
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    wanted = 20_000;
    const began = performance.now();
    vi.spyOn(partySync, "rawPosition").mockImplementation(() => wanted + performance.now() - began);
    setPartyActions(actions as unknown as PartyActions);
    welcome();
    usePlayer.setState({ role: "party", speaking: true, queue: tracks, index: 0, isPlaying: true });
  });

  afterEach(() => {
    setPartyActions(null);
    useParty.setState({ offsetMs: 0, view: null });
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("plays the queue at the position of the party, uncounted", () => {
    const [message, ...rest] = port.take();
    expect(rest).toEqual([]);
    expect(message).toMatchObject({ index: 0, playing: true, positionMs: 20_000, party: true, crossfadeMs: 0 });
    usePlayer.getState().setPosition(20_250);
    expect(port.take()).toEqual([]);
  });

  it("only corrects what is too far away, and gives the app time to follow", () => {
    port.take();
    vi.advanceTimersByTime(4000);
    port.emit("tick", state(0, true, 23_600));
    expect(port.take()).toEqual([]);
    port.emit("tick", state(0, true, 21_000));
    usePlayer.getState().setPosition(24_000);
    expect(port.take()).toMatchObject([{ positionMs: 24_000 }]);
    port.emit("tick", state(0, true, 22_000));
    usePlayer.getState().setPosition(24_100);
    expect(port.take()).toEqual([]);
  });

  it("plays earlier with the offset of the slider, also in the background", () => {
    port.take();
    useParty.setState({ offsetMs: 180 });
    expect(port.take()).toMatchObject([{ positionMs: 20_180 }]);
    usePlayer.getState().setPosition(20_000);
    expect(port.take()).toEqual([]);
    port.emit("suspend");
    expect(port.take()).toMatchObject([{ type: "handover", session: { party: true, offsetMs: 180 } }]);
  });

  it("waits for the common start", () => {
    port.take();
    wanted = -500;
    usePlayer.setState({ index: 1 });
    expect(port.take()).toMatchObject([{ index: 1, playing: false, positionMs: 0 }]);
    vi.advanceTimersByTime(501);
    expect(port.take()).toMatchObject([{ index: 1, playing: true }]);
  });

  it("does not repeat a track change that the app made by itself", () => {
    port.take();
    wanted = 0;
    port.emit("player", { ...state(1, true, 0), cause: "auto", jumped: false, failed: false });
    usePlayer.setState({ index: 1 });
    expect(port.take()).toEqual([]);
    expect(actions.next).not.toHaveBeenCalled();
  });

  function partyWith(changes: Partial<Party>) {
    const queue = tracks.map((entry, position) => ({ ...entry, entry: { id: 10 + position, addedBy: null } }));
    usePlayer.setState({ queue });
    const party = { entry_id: 10, next_entry_id: 11, duration_ms: 180_000, overlap_ms: 0, crossfade_s: 0, ...changes };
    useParty.setState({ view: { epoch: "e", seq: 1, invitations: [], party: party as Party } });
  }

  it("lets the app repeat and fade", () => {
    partyWith({ crossfade_s: 6 });
    port.take();
    usePlayer.setState({ repeat: "all" });
    expect(port.take()).toMatchObject([{ repeat: "all", crossfadeMs: 6000 }]);
  });

  it("does not send the app back when it is at the next track a little before the server", () => {
    partyWith({ overlap_ms: 6000 });
    port.take();
    wanted = 173_500;
    port.emit("player", { ...state(1, true, 0), cause: "auto", jumped: false, failed: false });
    usePlayer.getState().setPosition(173_600);
    expect(port.take()).toEqual([]);
    // But the server does not go there after all.
    vi.advanceTimersByTime(4000);
    usePlayer.getState().setPosition(177_500);
    expect(port.take()).toMatchObject([{ index: 0 }]);
  });

  it("turns the buttons of the notification into actions of the party", () => {
    const press = (next: object) => port.emit("player", { cause: "user", jumped: false, failed: false, ...next });
    press(state(0, false, 20_000));
    press(state(1, false, 0));
    press(state(0, false, 0));
    press(state(0, false, 9000, { jumped: true }));
    expect(actions.pause).toHaveBeenCalledTimes(1);
    expect(actions.next).toHaveBeenCalledTimes(1);
    expect(actions.playFromQueue).toHaveBeenCalledWith(0);
    expect(actions.seek).toHaveBeenCalledWith(9000);
  });

  it("stays in the party during a call, and is no speaker any more when another app plays", () => {
    const setSpeaker = vi.spyOn(partySync, "setSpeaker").mockResolvedValue();
    const event = { ...state(0, false, 20_000), cause: "user", jumped: false, failed: false };
    port.emit("player", { ...event, interruption: "short" });
    expect(setSpeaker).not.toHaveBeenCalled();
    port.emit("player", { ...event, interruption: "lost" });
    expect(setSpeaker).toHaveBeenCalledWith("client", clientId, false);
    expect(actions.pause).not.toHaveBeenCalled();
  });

  it("hands the party over to the app, and lets go when it is no speaker", () => {
    port.take();
    port.emit("suspend");
    expect(port.take()).toMatchObject([{ type: "handover", session: { party: true } }]);
    port.emit("resume", { ...idle, ...state(0, true, 20_000) });
    port.take();
    usePlayer.setState({ speaking: false });
    expect(port.take().map(({ type }) => type)).toEqual(["release"]);
  });
});
