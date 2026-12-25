import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { useRoutes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pwaCaching } from "../../pwaCaching";
import { queryDefaults } from "../App";
import { useLocale } from "../i18n";
import { api } from "./api";
import { useConnection } from "./connection";
import type { Me } from "./types";
import { routes } from "../routes";
import { mockFetch, renderWithProviders } from "../test/render";

function me(overrides: Partial<Me> = {}): Me {
  return {
    id: 1,
    username: "ada",
    role: "admin",
    created_at: "2026-01-01T00:00:00Z",
    locale: null,
    theme: "dark",
    color: "cover",
    normalize_volume: true,
    crossfade_s: 0,
    import_private: false,
    analyze_private: false,
    show_radios: true,
    smart_shuffle_every: 3,
    ...overrides,
  };
}

function errorResponse(status: number, code: string, message: string) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function AppWithProbe() {
  return useRoutes(routes);
}

const onlineDescriptor = Object.getOwnPropertyDescriptor(window.navigator, "onLine");

function setNavigatorOnline(value: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, value });
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  useConnection.setState({ online: true });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (onlineDescriptor) Object.defineProperty(window.navigator, "onLine", onlineDescriptor);
});

describe("pwaCaching", () => {
  it("only keeps successful cacheable covers automatically", async () => {
    type Plugin = { cacheWillUpdate?: (options: { response: Response }) => Promise<Response | null> };
    const update = (pwaCaching[1]?.options as { plugins: Plugin[] }).plugins[1]?.cacheWillUpdate;
    const shared = new Response(null, { headers: { "Cache-Control": "private, max-age=86400" } });
    const own = new Response(null, { headers: { "Cache-Control": "private, no-store" } });
    expect(await update?.({ response: shared })).toBe(shared);
    expect(await update?.({ response: own })).toBeNull();
    expect(await update?.({ response: new Response(null, { status: 401 }) })).toBeNull();
  });

  it("matches only the cached API paths with the third urlPattern", () => {
    const pattern = pwaCaching[2]?.urlPattern as (options: {
      url: URL;
      sameOrigin: boolean;
    }) => boolean;
    const matches = (path: string) =>
      pattern({ url: new URL(`https://app.example${path}`), sameOrigin: true });

    for (const path of [
      "/api/playlists",
      "/api/playlists/3",
      "/api/likes",
      "/api/home",
      "/api/auth/me",
      "/api/auth/status",
    ]) {
      expect(matches(path), path).toBe(true);
    }
    for (const path of [
      "/api/playlists/3/cover",
      "/api/tracks",
      "/api/tracks/1/stream",
      "/api/health",
      "/api/events",
      "/api/player-state",
    ]) {
      expect(matches(path), path).toBe(false);
    }
  });

  it("fetchDidSucceed throws for 502 and returns 200, 401 and 404 responses", async () => {
    type Options = {
      plugins?: {
        fetchDidSucceed?: (options: { request: Request; response: Response }) => Promise<Response>;
      }[];
    };
    const options = pwaCaching[2]?.options as Options;
    const fetchDidSucceed = options.plugins?.[1]?.fetchDidSucceed;
    expect(fetchDidSucceed).toBeTypeOf("function");

    const request = new Request("https://app.example/api/likes");
    const bad = new Response(null, { status: 502 });
    await expect(fetchDidSucceed?.({ request, response: bad })).rejects.toThrow();

    for (const status of [200, 401, 404]) {
      const response = new Response(null, { status });
      await expect(fetchDidSucceed?.({ request, response })).resolves.toBe(response);
    }
  });
});

describe("answers from the cache of the service worker", () => {
  it("are marked, so that the app fetches them again", async () => {
    type Plugin = {
      cachedResponseWillBeUsed?: (options: { cachedResponse?: Response }) => Promise<Response | undefined>;
    };
    const plugin = (pwaCaching[2]?.options as { plugins?: Plugin[] }).plugins?.[1];
    const stored = new Response("[1]", { headers: { "Content-Type": "application/json" } });
    const used = await plugin?.cachedResponseWillBeUsed?.({ cachedResponse: stored });
    expect(used?.headers.get("X-BS-Cached")).toBe("1");
    expect(used?.headers.get("Content-Type")).toBe("application/json");
    expect(await used?.json()).toEqual([1]);
    expect(await plugin?.cachedResponseWillBeUsed?.({})).toBeUndefined();
  });
});

describe("service worker caching behaviour", () => {
  it("calls fetch for a query with the app defaults while navigator.onLine is false", async () => {
    setNavigatorOnline(false);
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = new QueryClient({ defaultOptions: queryDefaults });

    const result = await client.fetchQuery({
      queryKey: ["offline-query"],
      queryFn: () => api.get<{ ok: boolean }>("/api/likes"),
    });

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("invalidates all queries once when the connection comes back", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me(),
    });
    const { queryClient } = renderWithProviders(<AppWithProbe />, { route: "/" });
    await screen.findByRole("complementary");
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    act(() => {
      useConnection.setState({ online: false });
    });
    expect(invalidateSpy).not.toHaveBeenCalled();

    act(() => {
      useConnection.setState({ online: true });
    });
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledTimes(1));
  });
});

describe("AuthGate without a connection", () => {
  it("shows the offline message and Try again in English, and retries", async () => {
    let reachable = false;
    mockFetch({
      "GET /api/health": () => ({ status: "ok" }),
      "GET /api/auth/status": () =>
        reachable ? { setup_required: false } : errorResponse(503, "offline", "down"),
      "GET /api/auth/me": () => (reachable ? me() : errorResponse(503, "offline", "down")),
    });
    renderWithProviders(<AppWithProbe />, { route: "/" });

    expect(await screen.findByText("No connection to the server.")).toBeTruthy();
    const retry = screen.getByRole("button", { name: "Try again" });
    reachable = true;
    fireEvent.click(retry);

    await screen.findByRole("complementary");
    expect(screen.queryByText("No connection to the server.")).toBeNull();
  });

  it("shows the offline message and Erneut versuchen in German", async () => {
    useLocale.setState({ locale: "de" });
    mockFetch({
      "GET /api/auth/status": () => errorResponse(503, "offline", "down"),
      "GET /api/auth/me": () => errorResponse(503, "offline", "down"),
    });
    renderWithProviders(<AppWithProbe />, { route: "/" });

    expect(await screen.findByText("Keine Verbindung zum Server.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Erneut versuchen" })).toBeTruthy();
  });
});

describe("clearApiCache on logout and login", () => {
  it("deletes bs-api on logout", async () => {
    const deleteMock = vi.fn(async () => true);
    vi.stubGlobal("caches", { delete: deleteMock });
    let loggedIn = true;
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () =>
        loggedIn ? me() : errorResponse(401, "not_authenticated", "Please log in."),
      "POST /api/auth/logout": () => {
        loggedIn = false;
        return new Response(null, { status: 204 });
      },
    });
    renderWithProviders(<AppWithProbe />, { route: "/settings/account" });
    fireEvent.click(await screen.findByRole("button", { name: "Log out" }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith("bs-api"));
    await screen.findByRole("heading", { name: "Log in" });
  });

  it("deletes bs-api on login", async () => {
    const deleteMock = vi.fn(async () => true);
    vi.stubGlobal("caches", { delete: deleteMock });
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me(),
      "POST /api/auth/login": () => me(),
    });
    renderWithProviders(<AppWithProbe />, { route: "/login" });
    await screen.findByRole("heading", { name: "Log in" });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ada" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    await screen.findByRole("complementary");
    expect(deleteMock).toHaveBeenCalledWith("bs-api");
  });

  it("still logs out and in without caches", async () => {
    vi.stubGlobal("caches", undefined);
    let loggedIn = true;
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () =>
        loggedIn ? me() : errorResponse(401, "not_authenticated", "Please log in."),
      "POST /api/auth/logout": () => {
        loggedIn = false;
        return new Response(null, { status: 204 });
      },
      "POST /api/auth/login": () => {
        loggedIn = true;
        return me();
      },
    });
    renderWithProviders(<AppWithProbe />, { route: "/settings/account" });
    fireEvent.click(await screen.findByRole("button", { name: "Log out" }));
    await screen.findByRole("heading", { name: "Log in" });

    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ada" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
    await screen.findByRole("complementary");
  });
});
