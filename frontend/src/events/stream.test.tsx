/** The event stream over time: silent death, waking up, missed events (SPEC §5.4). */
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConnection, useConnectionMonitor } from "../lib/connection";
import { ApiError } from "../lib/api";
import { clientId } from "../lib/clientId";
import type { Versions } from "../lib/types";
import { usePlayerSync } from "../player/session";
import { resetPlayer, usePlayer } from "../player/store";
import { FakeEventSource } from "../test/fakeEventSource";
import { clientTarget, FakePlayerServer, fakeTrack } from "../test/fakePlayerServer";
import { useServerEvents } from "./useServerEvents";

let server: FakePlayerServer;
let queryClient: QueryClient;
let versions: Versions;
/** Answer of `POST /api/events/alive`; `"dead"` = the network swallows the request. */
let alive: number | "dead";
let requests: string[];

const player = () => usePlayer.getState();
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const wakeUp = () => act(async () => void document.dispatchEvent(new Event("visibilitychange")));

function deliverSync() {
  act(() => FakeEventSource.last.sync(server.session, versions, `s${FakeEventSource.instances.length}`));
}

function otherPlays() {
  server.change(
    { queue: [1, 2, 3], original_queue: null, index: 0, is_playing: true, position_ms: 30000 },
    clientTarget("other"),
  );
}

async function open() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () => {
      usePlayerSync(7);
      useServerEvents("?client_id=me");
      useConnectionMonitor();
    },
    { wrapper },
  );
  deliverSync();
  await pass(10);
  return hook;
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetPlayer();
  FakeEventSource.instances = [];
  useConnection.setState({ online: true });
  queryClient = new QueryClient();
  versions = { likes: 1, playlists: 4 };
  alive = 200;
  requests = [];
  server = new FakePlayerServer();
  server.install();
  const inner = globalThis.fetch;
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", (input: RequestInfo, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${String(input).split("?")[0]}`);
    if (input !== "/api/events/alive") return inner(input, init);
    if (alive === "dead") {
      return new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))),
      );
    }
    const body = { epoch: server.session.epoch, seq: server.session.seq, versions };
    return Promise.resolve(new Response(JSON.stringify(body), { status: alive }));
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetPlayer();
});

describe("start", () => {
  it("takes everything from the stream instead of asking again", async () => {
    otherPlays();
    await open();
    expect(player()).toMatchObject({ role: "remote", isPlaying: true, index: 0 });
    expect(requests).not.toContain("GET /api/player");
  });

  it("loads the session itself when the stream does not come", async () => {
    otherPlays();
    renderHook(() => usePlayerSync(7));
    await pass(1900);
    expect(player().role).toBe("local");
    await pass(200);
    expect(player().role).toBe("remote");
  });

  it("does not let an older answer replace a newer event", async () => {
    server.change({ queue: [1, 2, 3], original_queue: null, index: 0 }, null);
    const old = JSON.stringify(server.session);
    const inner = globalThis.fetch;
    let first = true;
    vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
      if (input !== "/api/player" || !first) return inner(input, init);
      first = false;
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return new Response(old);
    });
    renderHook(() => {
      usePlayerSync(7);
    });
    await pass(2100); // the session is requested
    const { playerSync } = await import("../player/session");
    server.change({ is_playing: true }, clientTarget("other"));
    act(() => playerSync.receive({ ...server.session }));
    await pass(5000);
    expect(player()).toMatchObject({ role: "remote", isPlaying: true });
  });
});

describe("a stream that dies without an error", () => {
  it("is replaced after 40 s of silence", async () => {
    await open();
    otherPlays();
    await pass(39_000);
    expect(FakeEventSource.instances).toHaveLength(1);
    await pass(6_000);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.instances[0]?.closed).toBe(true);
    deliverSync();
    await pass(10);
    expect(player()).toMatchObject({ role: "remote", isPlaying: true });
  });

  it("is replaced at once when the page wakes up after a long time", async () => {
    await open();
    otherPlays();
    vi.setSystemTime(Date.now() + 10 * 60_000); // the device slept: no timer ran
    await wakeUp();
    expect(FakeEventSource.instances).toHaveLength(2);
    deliverSync();
    await pass(10);
    expect(player().role).toBe("remote");
  });

  it("is noticed after a short sleep because the server has closed it", async () => {
    await open();
    alive = 410;
    await wakeUp();
    await pass(10);
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it("is noticed when the server has news that did not arrive", async () => {
    await open();
    otherPlays();
    await wakeUp();
    await pass(900);
    expect(FakeEventSource.instances).toHaveLength(1);
    await pass(200);
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it("is replaced when the answer to a ping gets lost", async () => {
    await open();
    alive = "dead";
    act(() => FakeEventSource.last.emit("ping"));
    await pass(5000 + 1300);
    expect(FakeEventSource.instances).toHaveLength(2);
  });
});

describe("a stream that works", () => {
  it("answers every ping and is left alone", async () => {
    await open();
    requests = [];
    for (let round = 0; round < 10; round += 1) {
      await pass(20_000);
      act(() => FakeEventSource.last.emit("ping"));
    }
    await pass(2000);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(requests).toEqual(Array.from({ length: 10 }, () => "POST /api/events/alive"));
  });

  it("gives an event that is on its way time to arrive", async () => {
    await open();
    versions = { ...versions, likes: 2 };
    act(() => FakeEventSource.last.emit("ping"));
    await pass(500);
    act(() =>
      FakeEventSource.last.emit("changed", { topic: "likes", by: null, track_id: 1, liked: true }, "likes:2"),
    );
    await pass(2000);
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});

describe("errors", () => {
  it("leaves a dropped connection to the browser and opens a closed one with growing pauses", async () => {
    await open();
    act(() => FakeEventSource.last.fail(0));
    await pass(20_000);
    expect(FakeEventSource.instances).toHaveLength(1);
    const pauses: number[] = [];
    for (let round = 0; round < 4; round += 1) {
      const count = FakeEventSource.instances.length;
      act(() => FakeEventSource.last.fail(2));
      let waited = 0;
      while (FakeEventSource.instances.length === count) {
        await pass(100);
        waited += 100;
      }
      pauses.push(waited);
    }
    expect(pauses[0]).toBeGreaterThan(1500);
    expect(pauses[3]).toBeGreaterThan(pauses[0]!);
    expect(pauses[3]).toBeLessThanOrEqual(18_000);
  });
});

describe("after a gap", () => {
  const invalidated = (key: unknown[]) => queryClient.getQueryState(key)?.isInvalidated;

  function fill() {
    for (const key of [["playlists", "library"], ["likes"], ["artists"], ["home"]]) {
      queryClient.setQueryData(key, []);
    }
  }

  it("only the topics that changed are fetched again", async () => {
    await open();
    fill();
    versions = { ...versions, playlists: 5 };
    act(() => FakeEventSource.last.fail(0));
    deliverSync();
    await pass(600);
    expect(invalidated(["playlists", "library"])).toBe(true);
    expect(invalidated(["home"])).toBe(true);
    expect(invalidated(["likes"])).toBe(false);
    expect(invalidated(["artists"])).toBe(false);
  });

  it("nothing is fetched again when nothing changed", async () => {
    await open();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    requests = [];
    act(() => FakeEventSource.last.fail(0));
    deliverSync();
    await pass(3000);
    expect(spy).not.toHaveBeenCalled();
    expect(requests.filter((request) => request !== "GET /api/health")).toEqual([]);
  });

  it("everything is fetched again after a restart of the server", async () => {
    await open();
    fill();
    server.session = { ...server.session, epoch: "next", seq: 0 };
    versions = {};
    deliverSync();
    await pass(10);
    expect(invalidated(["artists"])).toBe(true);
    otherPlays();
    act(() => FakeEventSource.last.emit("player", server.session));
    await pass(10);
    expect(player().role).toBe("remote");
  });
});

describe("live data", () => {
  it("shows a like from another device at once in every list", async () => {
    await open();
    const [one, two] = [fakeTrack(1), fakeTrack(2)];
    queryClient.setQueryData(["tracks", {}], { items: [one, two], total: 2 });
    queryClient.setQueryData(["playlist", 3], { id: 3, entries: [{ track: one, position: 0 }] });
    queryClient.setQueryData(["album", 1], { id: 1, tracks: [two] });
    const album = queryClient.getQueryData(["album", 1]);
    act(() =>
      FakeEventSource.last.emit("changed", { topic: "likes", by: "phone", track_id: 1, liked: true }, "likes:2"),
    );
    expect(queryClient.getQueryData(["tracks", {}])).toEqual({ items: [{ ...one, liked: true }, two], total: 2 });
    expect(queryClient.getQueryData(["playlist", 3])).toMatchObject({ entries: [{ track: { liked: true } }] });
    expect(queryClient.getQueryData(["album", 1])).toBe(album);
  });

  it("does not repeat what this page did itself", async () => {
    await open();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    act(() => {
      FakeEventSource.last.emit("changed", { topic: "me", by: clientId }, "me:1");
      FakeEventSource.last.emit("changed", { topic: "likes", by: clientId, track_id: 1, liked: true }, "likes:2");
    });
    await pass(3000);
    expect(spy).not.toHaveBeenCalled();
    act(() => FakeEventSource.last.emit("changed", { topic: "me", by: "other" }, "me:2"));
    await pass(600);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("slows down while an import changes the library all the time", async () => {
    await open();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    for (let step = 0; step < 100; step += 1) {
      act(() =>
        FakeEventSource.last.emit("track", { id: step, youtube_id: "x", status: "ready" }, `library:${step}`),
      );
      await pass(100);
    }
    // 10 s of changes: 0.5 + 0.5 + 1 + 2 + 2 + 2 + 2
    expect(spy.mock.calls.length).toBeLessThanOrEqual(7);
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(5);
  });

  it("fetches lists again that the service worker answered from its cache", async () => {
    await open();
    const { noteAnswer } = await import("../lib/cachedAnswers");
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    noteAnswer(new Response("[]", { headers: { "X-BS-Cached": "1" } }));
    act(() => FakeEventSource.last.emit("ping"));
    await pass(600);
    expect(spy).toHaveBeenCalledTimes(1);
    act(() => FakeEventSource.last.emit("ping"));
    await pass(3000);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("a refetch that failed", () => {
  it("is repeated with the next ping, but not when the server refused it", async () => {
    await open();
    const calls = { lost: 0, refused: 0 };
    const observe = (key: "lost" | "refused", status: number) =>
      new QueryObserver(queryClient, {
        queryKey: ["admin", key],
        retry: false,
        queryFn: () => {
          calls[key] += 1;
          if (calls[key] === 2) throw new ApiError(status, "x", "x");
          return calls[key];
        },
      }).subscribe(() => {});
    const stop = [observe("lost", 0), observe("refused", 404)];
    await pass(10);
    await act(() => queryClient.invalidateQueries({ queryKey: ["admin"] }));
    expect(calls).toEqual({ lost: 2, refused: 2 });
    act(() => FakeEventSource.last.emit("ping"));
    await pass(10);
    expect(calls).toEqual({ lost: 3, refused: 2 });
    act(() => FakeEventSource.last.emit("ping"));
    await pass(10);
    expect(calls).toEqual({ lost: 3, refused: 2 });
    for (const unsubscribe of stop) unsubscribe();
  });
});

describe("transfer", () => {
  it("accepts the music when another device sends it here", async () => {
    otherPlays();
    await open();
    server.session.pending = clientTarget("me");
    act(() => FakeEventSource.last.emit("transfer_request", { transfer_id: "t1" }));
    await pass(10);
    expect(requests).toContain("POST /api/player/transfer/t1/accept");
    expect(server.session.active?.id).toBe("me");
  });
});
