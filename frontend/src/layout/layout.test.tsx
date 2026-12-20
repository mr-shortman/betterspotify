import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocation, useRoutes } from "react-router";
import { useLocale } from "../i18n";
import type { Me } from "../lib/types";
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
    normalize_volume: true,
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

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  document.documentElement.classList.remove("light", "dark");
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
    expect(within(sidebar).getByRole("link", { name: "Search" })).toBeTruthy();
    expect(within(sidebar).getByRole("link", { name: "Library" })).toBeTruthy();
    expect(within(sidebar).getByRole("link", { name: "Import" })).toBeTruthy();
    expect(within(sidebar).getByRole("link", { name: "Settings" })).toBeTruthy();
    expect(within(sidebar).getByRole("button", { name: "Log out" })).toBeTruthy();
    expect(within(sidebar).queryByRole("link", { name: "Admin" })).toBeNull();
  });

  it("shows Admin for an admin and translates labels to German", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me({ role: "admin" }),
    });
    useLocale.setState({ locale: "de" });
    renderWithProviders(<AppWithProbe />, { route: "/" });
    const sidebar = await screen.findByRole("complementary");
    await within(sidebar).findByRole("link", { name: "Startseite" });
    expect(within(sidebar).getByRole("link", { name: "Suche" })).toBeTruthy();
    expect(within(sidebar).getByRole("link", { name: "Bibliothek" })).toBeTruthy();
    expect(within(sidebar).getByRole("link", { name: "Importieren" })).toBeTruthy();
    expect(within(sidebar).getByRole("link", { name: "Einstellungen" })).toBeTruthy();
    expect(within(sidebar).getByRole("link", { name: "Admin" })).toBeTruthy();
    expect(within(sidebar).getByRole("button", { name: "Abmelden" })).toBeTruthy();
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
    const { queryClient } = renderWithProviders(<AppWithProbe />, { route: "/" });
    const clearSpy = vi.spyOn(queryClient, "clear");
    await screen.findByRole("button", { name: "Log out" });
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/login"));
    expect(loggedOut).toBe(1);
    expect(clearSpy).toHaveBeenCalled();
    await waitFor(() => expect(queryClient.getQueryData(["me"])).toBeNull());
    await screen.findByRole("heading", { name: "Log in" });
  });
});
