import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConnection } from "../lib/connection";
import type { PlayerContext } from "../lib/types";
import { clientTarget, FakePlayerServer, fakeTrack } from "../test/fakePlayerServer";
import { readLocal, writeLocal } from "./persistence";
import { suggestedIds } from "./queue";
import { PlayerSync, REPORT_MS } from "./session";
import { currentTrack, resetPlayer, usePlayer } from "./store";

const ctx: PlayerContext = { type: "tracks", id: null };
const tracks = [1, 2, 3, 4].map((id) => fakeTrack(id));

let server: FakePlayerServer;
let sync: PlayerSync;

const player = () => usePlayer.getState();
const queueIds = () => player().queue.map((track) => track.id);

/** Let all requests that are possible right now finish. */
async function settle(): Promise<void> {
  for (let step = 0; step < 100; step += 1) await Promise.resolve();
}

async function start(): Promise<void> {
  sync.start(7);
  await settle();
}

/** Another device plays tracks 1–4. */
function otherPlays(): void {
  server.change(
    { queue: [1, 2, 3, 4], original_queue: null, index: 0, is_playing: true, position_ms: 30000 },
    clientTarget("other"),
  );
}

async function loseConnection(): Promise<void> {
  server.online = false;
  useConnection.setState({ online: false });
  await settle();
}

async function reconnect(): Promise<void> {
  server.online = true;
  useConnection.setState({ online: true });
  await settle();
}

beforeEach(() => {
  localStorage.clear();
  resetPlayer();
  useConnection.setState({ online: true });
  server = new FakePlayerServer();
  server.install();
  sync = new PlayerSync("me");
});

afterEach(() => {
  sync.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetPlayer();
  localStorage.clear();
});

describe("this page plays", () => {
  it("sends what an action changed and becomes the active device", async () => {
    await start();
    player().playContext(tracks, 1, ctx);
    expect(player().isPlaying).toBe(true);
    await settle();
    const [patch] = server.sent("PATCH /api/player");
    expect(patch).toEqual({
      client_id: "me",
      base_revision: 0,
      automatic: false,
      changes: { queue: [1, 2, 3, 4], queued: [], index: 1, context: ctx, is_playing: true, position_ms: 0 },
    });
    expect(player().role).toBe("local");
    expect(sync.active).toBe(true);
    expect(server.sent("POST /api/player/progress")).toHaveLength(1);
  });

  it("sends and loads which tracks the user queued", async () => {
    await start();
    player().playContext(tracks.slice(0, 2), 0, ctx);
    await settle();
    player().addToQueue([fakeTrack(4)]);
    await settle();
    expect(server.sent("PATCH /api/player")[1]?.changes).toEqual({ queue: [1, 4, 2], queued: [1], index: 0 });

    server.change({ queue: [1, 4, 3, 2], queued: [1, 2], index: 0 });
    sync.receive({ ...server.session });
    await settle();
    expect(player().queue.map((track) => [track.id, track.queued ?? false])).toEqual([
      [1, false],
      [4, true],
      [3, true],
      [2, false],
    ]);
    player().addToQueue([fakeTrack(1)]);
    expect(queueIds()).toEqual([1, 4, 3, 1, 2]);
  });

  it("takes over the order of the server, and what the user did meanwhile runs on it", async () => {
    await start();
    player().setShuffle("on");
    await settle();
    // The server puts the order right with a second revision, and the user skips before that queue is here.
    const patch = server.patch.bind(server);
    server.patch = (body) => {
      server.patch = patch;
      patch(body);
      queueMicrotask(() => player().next());
      return server.change({ queue: [1, 4, 3, 2], queued: [], index: 0 });
    };
    player().playContext(tracks, 0, ctx);
    await settle();
    expect(queueIds()).toEqual([1, 4, 3, 2]);
    expect(player().index).toBe(1);
    expect(server.session).toMatchObject({ index: 1, track_id: 4, is_playing: true });
    expect(currentTrack(player())?.id).toBe(4);
  });

  it("keeps what the user does while the first queue is loading", async () => {
    server.change({ queue: [1, 2, 3], original_queue: null, index: 0 });
    sync.start(7);
    for (let step = 0; step < 100 && server.queueLoads === 0; step += 1) await Promise.resolve();
    expect(server.queueLoads).toBe(1);
    player().setShuffle("on");
    await settle();
    expect(server.session.shuffle).toBe(true);
    expect(player().shuffle).toBe(true);
  });

  it("sends the smart shuffle and shows what the server added", async () => {
    await start();
    player().playContext(tracks.slice(0, 3), 0, { type: "liked", id: null });
    player().setShuffle("smart");
    await settle();
    expect(server.session).toMatchObject({ shuffle: true, smart_shuffle: true });
    server.change({ queue: [1, 2, 4, 3], queued: [], index: 0 });
    sync.receive({ ...server.session });
    await settle();
    expect(player().smartShuffle).toBe(true);
    expect([...suggestedIds(player().queue, player().originalQueue, true)]).toEqual([4]);
    player().acceptSuggestion(4, { type: "liked", id: null });
    await settle();
    expect(server.originalQueue).toEqual([1, 2, 3, 4]);
    expect(server.queue).toEqual([1, 2, 4, 3]);
  });

  it("only sends the fields that differ", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    player().setPosition(5000);
    player().cycleRepeat();
    await settle();
    player().seek(60000);
    await settle();
    expect(server.sent("PATCH /api/player").slice(1).map((body) => body.changes)).toEqual([
      { repeat: "all" },
      { position_ms: 60000 },
    ]);
  });

  it("merges changes that wait for a running request", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    player().next();
    player().next();
    player().cycleRepeat();
    await settle();
    const patches = server.sent("PATCH /api/player");
    expect(patches).toHaveLength(2);
    expect(patches[1]?.changes).toEqual({ index: 2, repeat: "all", position_ms: 0 });
  });

  it("marks the end of a track as automatic and starts over after the last one", async () => {
    await start();
    player().playContext(tracks.slice(0, 2), 0, ctx);
    await settle();
    player().ended();
    await settle();
    player().setPosition(179000);
    player().ended();
    await settle();
    const [, next, last] = server.sent("PATCH /api/player");
    expect(next).toMatchObject({ automatic: true, changes: { index: 1, position_ms: 0 } });
    expect(last).toMatchObject({ automatic: true, changes: { is_playing: false, position_ms: 0 } });
  });

  it("reports every 10 s while playing", async () => {
    vi.useFakeTimers();
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    const before = server.sent("POST /api/player/progress").length;
    player().setPosition(10000);
    await vi.advanceTimersByTimeAsync(REPORT_MS);
    const reports = server.sent("POST /api/player/progress");
    expect(reports).toHaveLength(before + 1);
    expect(reports.at(-1)).toMatchObject({
      client_id: "me",
      position_ms: 10000,
      position_revision: 1,
      is_playing: true,
      volume: 1,
    });
  });

  it("does not jump when another device only toggles shuffle", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    player().setPosition(42000);
    const session = server.change({ queue: [1, 3, 2, 4], original_queue: [1, 2, 3, 4], index: 0, shuffle: true });
    session.position_ms = 40000;
    sync.receive(session);
    await settle();
    expect(queueIds()).toEqual([1, 3, 2, 4]);
    expect(player().shuffle).toBe(true);
    expect(player().positionMs).toBe(42000);
    expect(player().seekRequest).toBeNull();
  });

  it("follows a seek and a pause of another device", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    sync.receive(server.change({ position_ms: 90000, is_playing: false }));
    await settle();
    expect(player().positionMs).toBe(90000);
    expect(player().seekRequest).toBe(90000);
    expect(player().isPlaying).toBe(false);
  });

  it("ignores news that are older than its own change", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    const old = { ...server.session };
    player().next();
    await settle();
    sync.receive(old);
    await settle();
    expect(player().index).toBe(1);
  });

  it("goes silent when the music moves to another device", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    sync.receive(server.change({ position_ms: 20000 }, clientTarget("other")));
    expect(player().role).toBe("remote");
    await settle();
    expect(player().isPlaying).toBe(true);
    expect(player().target?.name).toBe("Browser other");
    expect(sync.active).toBe(false);
  });
});

describe("another device plays", () => {
  it("shows the session and lets the position run", async () => {
    vi.useFakeTimers();
    otherPlays();
    await start();
    expect(player().role).toBe("remote");
    expect(queueIds()).toEqual([1, 2, 3, 4]);
    expect(player().positionMs).toBe(30000);
    expect(player().durationMs).toBe(180000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(player().positionMs).toBe(35000);
    expect(server.sent("POST /api/player/progress")).toHaveLength(0);
  });

  it("does not count the time of a pause", async () => {
    vi.useFakeTimers();
    otherPlays();
    await start();
    player().pause();
    await vi.advanceTimersByTimeAsync(60000);
    player().play();
    await vi.advanceTimersByTimeAsync(2000);
    expect(player().positionMs).toBe(32000);
  });

  it("controls it instead of playing here", async () => {
    otherPlays();
    await start();
    player().playContext([fakeTrack(9)], 0, ctx);
    await settle();
    expect(player().role).toBe("remote");
    expect(server.session.active?.id).toBe("other");
    expect(server.queue).toEqual([9]);
    expect(player().durationMs).toBe(180000);
  });

  it("applies a tap from before the session was loaded to the active device", async () => {
    otherPlays();
    sync.start(7);
    player().playContext([fakeTrack(9)], 0, ctx);
    await settle();
    expect(player().role).toBe("remote");
    expect(server.queue).toEqual([9]);
    expect(server.session.active?.id).toBe("other");
    expect(server.sent("POST /api/player/claim")).toHaveLength(0);
  });

  it("takes the music over inside the tap", async () => {
    otherPlays();
    await start();
    const moving = sync.transfer({ kind: "client", id: "me" });
    expect(player().role).toBe("local");
    expect(player().isPlaying).toBe(true);
    expect(player().seekRequest).toBe(30000);
    await moving;
    await settle();
    expect(sync.active).toBe(true);
  });

  it("sets its volume at most 5 times per second", async () => {
    vi.useFakeTimers();
    otherPlays();
    await start();
    for (const volume of [0.9, 0.8, 0.7]) sync.setVolume(volume);
    expect(player().target?.volume).toBe(0.7);
    expect(player().volume).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(server.sent("PUT /api/player/volume")).toEqual([{ volume: 0.7 }]);
    sync.receiveVolume(0.9);
    expect(player().target?.volume).toBe(0.7);
    await vi.advanceTimersByTimeAsync(2000);
    sync.receiveVolume(0.4);
    expect(player().target?.volume).toBe(0.4);
  });

  it("plays here when the other device is gone", async () => {
    otherPlays();
    await start();
    sync.receive(server.change({ is_playing: false }, null));
    await settle();
    expect(player().role).toBe("local");
    expect(player().isPlaying).toBe(false);
    player().play();
    await settle();
    expect(sync.active).toBe(true);
    expect(player().isPlaying).toBe(true);
  });

  it("tells the user once why the music stopped", async () => {
    otherPlays();
    await start();
    expect(player().notice).toBeNull();
    const lost = server.change({ is_playing: false }, null);
    lost.notice = "target_lost";
    lost.notice_name = "Browser other";
    sync.receive(lost);
    await settle();
    const notice = player().notice;
    expect(notice).toMatchObject({ code: "target_lost", name: "Browser other" });
    sync.receive({ ...lost });
    await settle();
    expect(player().notice).toBe(notice);
  });

  it("does not tell a device that comes back that it was lost itself", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    player().pause();
    await settle();
    expect(sync.active).toBe(true);
    const lost = server.change({ is_playing: false }, null);
    lost.notice = "target_lost";
    lost.notice_name = "Browser me";
    sync.receive(lost);
    await settle();
    expect(sync.active).toBe(false);
    expect(player().notice).toBeNull();
  });

  it("knows that it was lost itself also after it said goodbye", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    player().pause();
    await settle();
    sync.loggedOut();
    server.change({ is_playing: false }, null);
    server.session.notice = "target_lost";
    server.session.notice_name = "Browser me";
    await sync.load();
    expect(player().role).toBe("local");
    expect(player().notice).toBeNull();
  });

  it("hears of another device that was lost while this one was away", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    player().pause();
    await settle();
    sync.loggedOut();
    server.change({ is_playing: false }, null);
    server.session.notice = "target_lost";
    server.session.notice_name = "Browser other";
    await sync.load();
    expect(player().notice).toMatchObject({ code: "target_lost", name: "Browser other" });
  });
});

describe("conflicts", () => {
  it("repeats the action on top of the other change", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    server.beforePatch = () => server.change({ index: 2 });
    player().next();
    await settle();
    expect(server.session.index).toBe(3);
    expect(player().index).toBe(3);
    server.beforePatch = () => server.change({ shuffle: true });
    player().cycleRepeat();
    await settle();
    expect(server.session).toMatchObject({ shuffle: true, repeat: "all" });
    expect(player()).toMatchObject({ shuffle: true, repeat: "all" });
  });

  it("does not skip twice when the track ends while someone skips", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    server.beforePatch = () => server.change({ index: 1 });
    player().ended();
    await settle();
    expect(server.session.index).toBe(1);
    expect(player().index).toBe(1);
  });

  it("still goes on after the end when the other change did not touch the position", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    server.beforePatch = () => server.change({ repeat: "all" });
    player().ended();
    await settle();
    expect(server.session).toMatchObject({ index: 1, repeat: "all" });
  });

  it("plays on the other device when both start at the same time", async () => {
    await start();
    server.beforePatch = otherPlays;
    player().playContext([fakeTrack(9)], 0, ctx);
    await settle();
    expect(player().role).toBe("remote");
    expect(server.queue).toEqual([9]);
    expect(server.session.active?.id).toBe("other");
  });

  it("shows the server's session when its answer is not what was sent", async () => {
    await start();
    server.beforePatch = () => {
      server.beforePatch = null;
    };
    const original = server.change.bind(server);
    server.change = (changes, active) => {
      original({ ...changes, queue: [2, 3, 4], index: 0 }, active);
      server.session.revision += 1;
      server.session.queue_revision = server.session.revision;
      return { ...server.session };
    };
    player().playContext(tracks, 1, ctx);
    await settle();
    expect(queueIds()).toEqual([2, 3, 4]);
    expect(player().index).toBe(0);
  });
});

describe("without a connection", () => {
  it("claims the session after a reconnect while playing", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    await loseConnection();
    expect(player().isPlaying).toBe(true);
    player().next();
    player().setPosition(8000);
    server.change({ is_playing: false }, null);
    await reconnect();
    const [claim] = server.sent("POST /api/player/claim");
    expect(claim).toMatchObject({
      client_id: "me",
      is_playing: true,
      position_ms: 8000,
      state: { queue: [1, 2, 3, 4], index: 1 },
    });
    expect(claim?.action_age_ms).toBeLessThan(1000);
    expect(sync.active).toBe(true);
    expect(player().positionMs).toBe(8000);
    expect(player().seekRequest).toBeNull();
  });

  it("gives up when the other device was used more recently", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    await loseConnection();
    otherPlays();
    server.acceptClaim = false;
    await reconnect();
    expect(player().role).toBe("remote");
    expect(player().target?.id).toBe("other");
    expect(sync.active).toBe(false);
  });

  it("goes on without a jump after a short interruption", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    await loseConnection();
    player().setPosition(33000);
    server.session.position_ms = 30000;
    await reconnect();
    expect(server.sent("POST /api/player/claim")).toHaveLength(0);
    expect(player().positionMs).toBe(33000);
    expect(player().seekRequest).toBeNull();
    expect(sync.active).toBe(true);
  });

  it("claims after a restart of the server", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    server.session.active = null;
    server.session.is_playing = false;
    sync.receive({ ...server.session });
    await settle();
    expect(server.sent("POST /api/player/claim")).toHaveLength(1);
    expect(player().isPlaying).toBe(true);
    expect(sync.active).toBe(true);
  });

  it("claims when a report finds out that the server gave up on this page", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    await settle();
    server.change({ is_playing: false }, null);
    await sync.report();
    await settle();
    expect(server.sent("POST /api/player/claim")).toHaveLength(1);
    expect(sync.active).toBe(true);
  });

  it("turns a remote control into a paused local player", async () => {
    otherPlays();
    await start();
    await loseConnection();
    expect(player()).toMatchObject({ role: "local", isPlaying: false, target: null });
    expect(currentTrack(player())?.id).toBe(1);
    await reconnect();
    expect(player()).toMatchObject({ role: "remote", isPlaying: true });
    expect(server.sent("PATCH /api/player")).toHaveLength(0);
  });

  it("sends paused offline changes when nobody else changed the session", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    player().pause();
    await settle();
    await loseConnection();
    player().next();
    expect(player().index).toBe(1);
    await reconnect();
    expect(server.sent("PATCH /api/player").at(-1)?.changes).toEqual({ index: 1, position_ms: 0 });
  });

  it("drops paused offline changes when the session went on", async () => {
    await start();
    player().playContext(tracks, 0, ctx);
    player().pause();
    await settle();
    await loseConnection();
    player().next();
    server.change({ index: 3 });
    await reconnect();
    expect(player().index).toBe(3);
    expect(server.session.index).toBe(3);
  });

  it("starts from the local copy and sends it later", async () => {
    server.change({ queue: [1, 2, 3, 4], index: 0 }, null);
    writeLocal(7, {
      state: {
        queue: [1, 2, 3, 4],
        original_queue: null,
        index: 2,
        position_ms: 7000,
        context: ctx,
        shuffle: false,
        repeat: "off",
        volume: 0.5,
      },
      updated_at: "2026-01-01T00:00:00Z",
      revision: 1,
      changed_offline: true,
    });
    await start();
    expect(player().volume).toBe(0.5);
    expect(player().index).toBe(2);
    expect(player().isPlaying).toBe(false);
    expect(server.session).toMatchObject({ index: 2, position_ms: 7000 });
  });
});

describe("a browser that refuses to play", () => {
  it("pauses, tells the server and asks for a tap", async () => {
    await start();
    sync.receive(
      server.change({ queue: [1, 2], index: 0, is_playing: true }, clientTarget("me")),
    );
    await settle();
    await sync.playBlocked();
    await settle();
    expect(server.sent("POST /api/player/blocked")).toHaveLength(1);
    expect(player().isPlaying).toBe(false);
    expect(player().notice).toMatchObject({ code: "play_blocked", name: null });
  });
});

describe("answers that were on their way", () => {
  it("does not start again when an older report is answered after the refusal", async () => {
    await start();
    const playing = server.change({ queue: [1, 2], index: 0, is_playing: true }, clientTarget("me"));
    sync.receive(playing);
    await settle();
    const blocked = sync.playBlocked();
    sync.receive({ ...playing });
    await settle();
    await blocked;
    await settle();
    expect(player().isPlaying).toBe(false);
    expect(server.session.is_playing).toBe(false);
    expect(server.sent("PATCH /api/player")).toHaveLength(0);
  });

  it("shows a notice even when the next session follows at once", async () => {
    otherPlays();
    await start();
    const blocked = server.change({ is_playing: false });
    blocked.notice = "play_blocked";
    blocked.notice_name = "Browser other";
    sync.receive(blocked);
    sync.receive(server.change({ repeat: "all" }));
    await settle();
    expect(player().notice).toMatchObject({ code: "play_blocked", name: "Browser other" });
  });
});

describe("leaving", () => {
  it("says goodbye with a request that survives the page", async () => {
    await start();
    const spy = vi.spyOn(globalThis, "fetch");
    sync.leave();
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith("/api/player/leave", expect.objectContaining({ keepalive: true })),
    );
    expect(readLocal(7)).toBeNull();
  });
});
