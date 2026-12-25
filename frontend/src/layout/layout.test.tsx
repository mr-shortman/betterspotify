import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocation, useRoutes } from "react-router";
import { useLocale } from "../i18n";
import { useConnection } from "../lib/connection";
import type { Me, PlayerContext, Track } from "../lib/types";
import { FullscreenPlayer } from "../player/FullscreenPlayer";
import { MiniPlayer } from "../player/MiniPlayer";
import { PlayerBar } from "../player/PlayerBar";
import { resetPlayer, usePlayer } from "../player/store";
import { routes } from "../routes";
import { mockFetch, renderWithProviders } from "../test/render";

function me(overrides: Partial<Me> = {}): Me {
  return {
    id: 1,
    username: "ada",
    role: "user",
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

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function AppWithProbe() {
  const matched = useRoutes(routes);
  return (
    <>
      {matched}
      <LocationProbe />
    </>
  );
}

function track(id: number): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 3, name: `Artist ${id}` },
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
  };
}

const ctx: PlayerContext = { type: "tracks", id: null };

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  document.documentElement.classList.remove("light", "dark");
  useConnection.setState({ online: true });
  resetPlayer();
});

afterEach(() => {
  cleanup();
});

describe("AppLayout and Sidebar", () => {
  it("shows the main navigation without Admin for a normal user", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me({ role: "user" }),
    });
    renderWithProviders(<AppWithProbe />, { route: "/" });
    // The sidebar (complementary) and the mobile tab bar both carry the main navigation.
    const sidebar = await screen.findByRole("complementary");
    await within(sidebar).findByRole("link", { name: "Home" });
    expect(within(sidebar).getByRole("link", { name: "Library" })).toBeTruthy();
    expect(within(sidebar).getByRole("link", { name: "Liked songs" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Search" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Downloads" }).getAttribute("href")).toBe("/import");
    expect(screen.getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/settings");
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });

  it("translates labels to German", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me({ role: "admin" }),
    });
    useLocale.setState({ locale: "de" });
    renderWithProviders(<AppWithProbe />, { route: "/" });
    const sidebar = await screen.findByRole("complementary");
    await within(sidebar).findByRole("link", { name: "Start" });
    expect(within(sidebar).getByRole("link", { name: "Bibliothek" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Suche" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Einstellungen" })).toBeTruthy();
  });

  it("shows how many tracks are loading and that something waits for the user", async () => {
    const job = { id: 1, status: "running", total: 10, done: 3, failed: 1, skipped: 1, created_at: "2026-01-01T00:00:00Z" };
    let spotify: unknown[] = [];
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me(),
      "GET /api/import/jobs": () => [job, { ...job, id: 2, status: "done" }],
      "GET /api/spotify-imports": () => spotify,
    });
    renderWithProviders(<AppWithProbe />, { route: "/" });
    expect(await screen.findByRole("link", { name: "Downloads, 5 loading" })).toBeTruthy();
    cleanup();
    job.status = "done";
    spotify = [{ id: 1, status: "review" }];
    renderWithProviders(<AppWithProbe />, { route: "/" });
    expect(await screen.findByRole("link", { name: "Downloads, needs your attention" })).toBeTruthy();
  });

  it("goes back, or home from the first page", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me(),
    });
    renderWithProviders(<AppWithProbe />, { route: "/settings" });
    fireEvent.click(await screen.findByRole("link", { name: "Playback" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/settings"));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("redirects a normal user from /admin to /", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me({ role: "user" }),
    });
    renderWithProviders(<AppWithProbe />, { route: "/admin" });
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });

  it("logs out, clears the cache and navigates to login", async () => {
    let loggedOut = 0;
    let loggedIn = true;
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () =>
        loggedIn
          ? me()
          : new Response(JSON.stringify({ error: { code: "not_authenticated", message: "x" } }), {
              status: 401,
              headers: { "Content-Type": "application/json" },
            }),
      "POST /api/auth/logout": () => {
        loggedOut += 1;
        loggedIn = false;
        return new Response(null, { status: 204 });
      },
    });
    const { queryClient } = renderWithProviders(<AppWithProbe />, { route: "/settings/account" });
    const clearSpy = vi.spyOn(queryClient, "clear");
    await screen.findByRole("button", { name: "Log out" });
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/login"));
    expect(loggedOut).toBe(1);
    expect(clearSpy).toHaveBeenCalled();
    await waitFor(() => expect(queryClient.getQueryData(["me"])).toBeNull());
    await screen.findByRole("heading", { name: "Log in" });
  });

  it("keeps the safe areas and viewport height", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me(),
    });
    const { container } = renderWithProviders(<AppWithProbe />, { route: "/" });
    await screen.findByRole("complementary");
    const root = container.firstChild as HTMLElement;
    expect(root.className).toContain("h-dvh");
    expect(root.className).toContain("pl-[env(safe-area-inset-left)]");
    expect(root.className).toContain("pr-[env(safe-area-inset-right)]");
    const top = root.firstElementChild as HTMLElement;
    expect(top.getAttribute("aria-hidden")).toBe("true");
    expect(top.className).toContain("safe-area-inset-top");
    const main = container.querySelector("main") as HTMLElement;
    expect(main.className).toContain("safe-area-inset-bottom");
    const playerBar = container.querySelector("#player-bar") as HTMLElement;
    expect(playerBar.className).toContain("bottom-[calc(1.5rem+env(safe-area-inset-bottom))]");
    const tabBar = screen.getAllByRole("navigation", { name: "Homejam" }).at(-1) as HTMLElement;
    expect(tabBar.parentElement?.className).toContain("safe-area-inset-bottom");
  });

  it("shows the offline banner only while offline", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me(),
    });
    renderWithProviders(<AppWithProbe />, { route: "/" });
    await screen.findByRole("complementary");
    expect(screen.queryByText("No connection to the server.")).toBeNull();

    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    const banner = screen.getByText("No connection to the server.");
    expect(banner.closest('[role="status"]')).toBeTruthy();

    act(() => {
      useLocale.setState({ locale: "de" });
    });
    expect(screen.getByText("Keine Verbindung zum Server.")).toBeTruthy();

    act(() => {
      useConnection.setState({ online: true });
    });
    expect(screen.queryByText("Keine Verbindung zum Server.")).toBeNull();
  });
});

describe("WaitingHint", () => {
  it("shows the waiting text in the mini player in English and German", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.setState({ waitingForNetwork: true });
    const first = renderWithProviders(<MiniPlayer onOpen={vi.fn()} />, { route: "/" });
    expect(screen.getByText("Waiting for connection…")).toBeTruthy();
    first.unmount();

    useLocale.setState({ locale: "de" });
    renderWithProviders(<MiniPlayer onOpen={vi.fn()} />, { route: "/" });
    expect(screen.getByText("Warte auf Verbindung…")).toBeTruthy();
  });

  it("shows the waiting text in the full-screen player in English and German", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    usePlayer.setState({ waitingForNetwork: true });
    const first = renderWithProviders(<FullscreenPlayer open onClose={vi.fn()} />, { route: "/" });
    expect(screen.getByText("Waiting for connection…")).toBeTruthy();
    first.unmount();

    useLocale.setState({ locale: "de" });
    renderWithProviders(<FullscreenPlayer open onClose={vi.fn()} />, { route: "/" });
    expect(screen.getByText("Warte auf Verbindung…")).toBeTruthy();
  });

  it("shows the waiting text in the player bar and hides it when not waiting", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const { unmount } = renderWithProviders(<PlayerBar />, { route: "/" });
    expect(screen.queryByText("Waiting for connection…")).toBeNull();
    unmount();

    usePlayer.setState({ waitingForNetwork: true });
    renderWithProviders(<PlayerBar />, { route: "/" });
    expect(screen.getByText("Waiting for connection…")).toBeTruthy();
  });
});
