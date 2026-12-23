import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorMessage } from "../i18n/errors";
import { api, ApiError } from "./api";
import {
  checkConnection,
  PROBE_INTERVAL_MS,
  PROBE_TIMEOUT_MS,
  useConnection,
  useConnectionMonitor,
} from "./connection";

beforeEach(() => {
  useConnection.setState({ online: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("checkConnection", () => {
  it("returns true for a 200 response and updates the store", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(checkConnection()).resolves.toBe(true);
    expect(useConnection.getState().online).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("/api/health", expect.objectContaining({ cache: "no-store" }));
  });

  it("returns false for 502 and a rejected fetch", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 502 })));
    await expect(checkConnection()).resolves.toBe(false);
    expect(useConnection.getState().online).toBe(false);

    useConnection.setState({ online: true });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("network"))));
    await expect(checkConnection()).resolves.toBe(false);
    expect(useConnection.getState().online).toBe(false);
  });

  it("returns false when the probe hangs for the timeout", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    const promise = checkConnection();
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS);
    await expect(promise).resolves.toBe(false);
    expect(useConnection.getState().online).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/health",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("shares one request between concurrent calls", async () => {
    let resolveResponse: (response: Response) => void = () => {};
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveResponse = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const first = checkConnection();
    const second = checkConnection();
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolveResponse(new Response(null, { status: 200 }));
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
  });
});

describe("useConnectionMonitor", () => {
  it("goes offline at once, probes every 5 s and comes back online with the first 200", async () => {
    vi.useFakeTimers();
    let status = 502;
    const fetchMock = vi.fn(async () => new Response(null, { status }));
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = renderHook(() => useConnectionMonitor());
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(useConnection.getState().online).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROBE_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useConnection.getState().online).toBe(false);

    status = 200;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROBE_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(useConnection.getState().online).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROBE_INTERVAL_MS * 2);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    unmount();
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(useConnection.getState().online).toBe(true);
  });

  it("probes on the online event and when the app becomes visible", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { unmount } = renderHook(() => useConnectionMonitor());
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    unmount();
  });
});

describe("api offline", () => {
  it("throws ApiError offline when fetch rejects and translates the code", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("network"))));
    let failure: unknown;
    try {
      await api.get("/api/tracks/1/playlists");
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 0, code: "offline", message: "Server not reachable" });
    expect(errorMessage(failure, "en")).toBe("No connection to the server.");
    expect(errorMessage(failure, "de")).toBe("Keine Verbindung zum Server.");
  });
});
