/** Downloads inside the Android app: the page says what it wants, the app does the rest. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeTrack } from "../test/fakePlayerServer";
import { mockFetch } from "../test/render";

type Message = Record<string, unknown> & { type: string; id: number };

const files = { state: null as string | null, stored: {} as Record<string, number>, freeBytes: 1000 };
let sent: Message[];
let emit: (event: object) => void;
let likes: () => unknown;

beforeEach(() => {
  vi.resetModules();
  sent = [];
  Object.assign(files, { state: null, stored: {} });
  const port = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    postMessage(text: string) {
      const message = JSON.parse(text) as Message;
      sent.push(message);
      const answers: Record<string, () => unknown> = {
        offline_read: () => files,
        offline_write: () => {
          files.state = message.state as string;
          return null;
        },
        offline_delete: () => {
          delete files.stored[message.youtubeId as string];
          return null;
        },
        offline_clear: () => null,
        offline_download: () => ((message.tracks as unknown[]).length > 0 ? "syncing" : "idle"),
      };
      const answer = answers[message.type];
      if (answer) queueMicrotask(() => emit({ type: "result", id: message.id, ok: true, value: answer() }));
    },
  };
  emit = (event) => port.onmessage?.(new MessageEvent("message", { data: JSON.stringify(event) }));
  vi.stubGlobal("betterspotifyApp", { protocols: [1], appVersion: "1", clientId: "app", deviceName: "Pixel" });
  vi.stubGlobal("betterspotifyBridge", port);
  likes = () => [fakeTrack(1), fakeTrack(2)];
  mockFetch({ "GET /api/likes": () => likes(), "GET /api/playlists": () => [], "GET /api/health": () => ({}) });
});

afterEach(() => vi.unstubAllGlobals());

const source = { key: "liked", type: "liked" as const, id: null, name: "", tracks: [fakeTrack(1)] };

async function open() {
  const sync = await import("./sync");
  const { useOffline } = await import("./store");
  const { followApp } = await import("./nativeFiles");
  const { nativeApp } = await import("../native/app");
  followApp(nativeApp!);
  await sync.loadOffline(7);
  return { sync, useOffline };
}

const wanted = () =>
  sent.filter(({ type }) => type === "offline_download").map(({ tracks }) => (tracks as { id: number }[]).map(({ id }) => id));

it("hands over the whole list and follows the progress", async () => {
  const { sync, useOffline } = await open();
  await sync.enableSource(source);
  expect(wanted()).toEqual([[1, 2]]);
  expect(useOffline.getState().status).toBe("syncing");
  emit({ type: "offline_saved", youtubeId: "vid00000001", bytes: 50 });
  emit({ type: "offline_status", status: "idle" });
  expect(useOffline.getState()).toMatchObject({ status: "idle", bytes: { vid00000001: 50 } });
  expect(useOffline.getState().available.has("vid00000001")).toBe(true);
  emit({ type: "offline_missing", youtubeId: "vid00000001" });
  expect(useOffline.getState().available.size).toBe(0);
});

it("hands over the list without a connection as well", async () => {
  const { sync } = await open();
  likes = () => {
    throw new TypeError("network");
  };
  await sync.enableSource(source);
  expect(wanted()).toEqual([[1]]);
});

it("finds what was downloaded while the page was closed", async () => {
  files.state = JSON.stringify({ version: 1, user_id: 7, sources: [source], bytes: {} });
  files.stored = { vid00000001: 70 };
  const { useOffline } = await open();
  expect(useOffline.getState().sources).toHaveLength(1);
  expect(useOffline.getState().bytes).toEqual({ vid00000001: 70 });
});

it("deletes what is not wanted any more and everything of another user", async () => {
  files.state = JSON.stringify({ version: 1, user_id: 7, sources: [source], bytes: {} });
  files.stored = { vid00000001: 70 };
  const { sync } = await open();
  await sync.disableSource("liked");
  expect(files.stored).toEqual({});
  expect(wanted().at(-1)).toEqual([]);
  await sync.loadOffline(8);
  expect(sent.some(({ type }) => type === "offline_clear")).toBe(true);
});
