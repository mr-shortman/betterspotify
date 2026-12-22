import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";
import { clientId } from "./clientId";
import { useConnection } from "./connection";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useConnection.setState({ online: true });
});

/** A connection that died silently: the request only ends when it is given up. */
function deadConnection() {
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path === "/api/health"
      ? Promise.resolve(new Response("{}"))
      : new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))),
        ),
  );
}

it.each([
  ["PATCH /api/player", () => api.patch("/api/player", {}), 10_000],
  ["GET /api/home", () => api.get("/api/home"), 30_000],
] as const)("gives up on a dead connection: %s", async (_name, call, timeout) => {
  deadConnection();
  let error: unknown = null;
  call().catch((reason: unknown) => (error = reason));
  await vi.advanceTimersByTimeAsync(timeout - 1);
  expect(error).toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 0, code: "offline" });
});

it("lets an import take as long as it needs", async () => {
  deadConnection();
  let ended = false;
  void api.post("/api/import/preview", {}).finally(() => (ended = true));
  await vi.advanceTimersByTimeAsync(300_000);
  expect(ended).toBe(false);
});

it("names this page in every request", async () => {
  const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  await api.put("/api/likes/1");
  await api.post("/api/history", { track_id: 1 });
  for (const call of fetchMock.mock.calls as unknown as Array<[string, RequestInit]>) {
    expect(new Headers(call[1].headers).get("X-Client-Id")).toBe(clientId);
  }
});
