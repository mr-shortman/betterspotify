import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConnection } from "../lib/connection";
import { mockFetch } from "../test/render";
import { MAX_WAITING, sendPlay, sendWaitingPlays } from "./playOutbox";

const KEY = "bs.plays.1";
const waiting = () => JSON.parse(localStorage.getItem(KEY) ?? "[]") as { track_id: number; played_at: string }[];
const play = (id: number) => ({ track_id: id, played_ms: 30000 });

let batches: number[][];
let answer: () => Response;

beforeEach(() => {
  localStorage.clear();
  batches = [];
  answer = () => new Response(null, { status: 204 });
  useConnection.setState({ online: true, offlineMode: false });
  mockFetch({
    "GET /api/health": () => ({}),
    "POST /api/history": () => answer(),
    "POST /api/history/batch": (init) => {
      const { plays } = JSON.parse(String(init?.body)) as { plays: { track_id: number }[] };
      batches.push(plays.map(({ track_id }) => track_id));
      return answer();
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  useConnection.setState({ online: true, offlineMode: false });
});

describe("plays without a connection", () => {
  it("wait with their time and arrive later in one request", async () => {
    vi.useFakeTimers({ now: new Date("2026-05-01T10:00:00Z"), toFake: ["Date"] });
    useConnection.setState({ online: false, offlineMode: true });
    await sendPlay(1, play(7), null);
    vi.setSystemTime(new Date("2026-05-01T10:05:00Z"));
    await sendPlay(1, play(8), null);
    expect(waiting().map((entry) => entry.played_at)).toEqual(["2026-05-01T10:00:00.000Z", "2026-05-01T10:05:00.000Z"]);
    await sendWaitingPlays(1);
    expect(waiting()).toHaveLength(2);

    useConnection.setState({ online: true, offlineMode: false });
    await sendWaitingPlays(1);
    expect(batches).toEqual([[7, 8]]);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("stay when the server fails, and go when it refuses them for good", async () => {
    answer = () => new Response(null, { status: 503 });
    await sendPlay(1, play(7), null);
    await sendWaitingPlays(1);
    expect(waiting()).toHaveLength(1);
    answer = () => new Response(null, { status: 422 });
    await sendWaitingPlays(1);
    expect(waiting()).toHaveLength(0);
  });

  it("are not kept when the play itself was wrong", async () => {
    answer = () => new Response(null, { status: 404 });
    await sendPlay(1, play(7), null);
    expect(waiting()).toHaveLength(0);
  });

  it("belong to one user and are limited", async () => {
    const old = Array.from({ length: MAX_WAITING }, (_, id) => ({ ...play(id), played_at: `t${id}` }));
    localStorage.setItem(KEY, JSON.stringify(old));
    useConnection.setState({ online: false, offlineMode: true });
    await sendPlay(1, play(99999), null);
    expect(waiting()).toHaveLength(MAX_WAITING);
    expect(waiting().at(-1)?.track_id).toBe(99999);
    expect(waiting()[0]?.track_id).toBe(1);

    useConnection.setState({ online: true, offlineMode: false });
    await sendWaitingPlays(2);
    expect(batches).toEqual([]);
    await sendWaitingPlays(1);
    expect(batches.map((batch) => batch.length)).toEqual(Array(MAX_WAITING / 500).fill(500));
  });
});
