import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocation, useRoutes } from "react-router";
import { useLocale } from "../i18n";
import type { Me } from "../lib/types";
import { ownPath } from "./LoginPage";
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

function submitLogin(username = "ada", password = "secret") {
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: username } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  document.documentElement.classList.remove("light", "dark");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AuthGate", () => {
  it("redirects to the setup page when setup is required", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: true }),
      "GET /api/auth/me": () => errorResponse(401, "not_authenticated", "Please log in."),
    });
    renderWithProviders(<AppWithProbe />, { route: "/" });
    await screen.findByRole("heading", { name: "Create your account" });
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/setup"));
  });

  it("redirects to login with the current path as next when logged out", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => errorResponse(401, "not_authenticated", "Please log in."),
    });
    renderWithProviders(<AppWithProbe />, { route: "/some/path" });
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/login?next=%2Fsome%2Fpath"),
    );
  });

  it("applies theme and locale from me", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me({ theme: "light", locale: "de" }),
    });
    renderWithProviders(<AppWithProbe />, { route: "/" });
    await waitFor(() => expect(document.documentElement.classList.contains("light")).toBe(true));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(useLocale.getState().locale).toBe("de");
  });

  it("keeps the dark theme and the locale when me has none", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me({ theme: "dark", locale: null }),
    });
    renderWithProviders(<AppWithProbe />, { route: "/" });
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
    expect(document.documentElement.classList.contains("light")).toBe(false);
    expect(useLocale.getState().locale).toBe("en");
  });
});

describe("LoginPage", () => {
  it("shows the wrong-credentials error in English", async () => {
    mockFetch({
      "POST /api/auth/login": () =>
        errorResponse(401, "invalid_credentials", "Wrong username or password."),
    });
    renderWithProviders(<AppWithProbe />, { route: "/login" });
    submitLogin();
    await screen.findByText("Wrong username or password.");
  });

  it("shows the wrong-credentials error in German when the locale is de", async () => {
    mockFetch({
      "POST /api/auth/login": () =>
        errorResponse(401, "invalid_credentials", "Wrong username or password."),
    });
    useLocale.setState({ locale: "de" });
    renderWithProviders(<AppWithProbe />, { route: "/login" });
    fireEvent.change(screen.getByLabelText("Benutzername"), { target: { value: "ada" } });
    fireEvent.change(screen.getByLabelText("Passwort"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Anmelden" }));
    await screen.findByText("Benutzername oder Passwort falsch.");
  });

  it("navigates to the next path after a successful login", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me(),
      "POST /api/auth/login": () => me(),
    });
    renderWithProviders(<AppWithProbe />, { route: "/login?next=%2Flibrary" });
    submitLogin();
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/library"));
  });

  it("ignores an external next path", async () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me(),
      "POST /api/auth/login": () => me(),
    });
    renderWithProviders(<AppWithProbe />, { route: "/login?next=https://evil.example" });
    submitLogin();
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });

  it("disables the submit button while the login is pending", async () => {
    let resolveLogin: ((value: unknown) => void) | undefined;
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me(),
      "POST /api/auth/login": () =>
        new Promise<unknown>((resolve) => {
          resolveLogin = resolve;
        }),
    });
    const { queryClient } = renderWithProviders(<AppWithProbe />, { route: "/login" });
    submitLogin();
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Log in" }) as HTMLButtonElement).disabled).toBe(true),
    );
    resolveLogin?.(me());
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
    expect(queryClient.getQueryData(["me"])).toEqual(me());
  });
});

describe("SetupPage", () => {
  it("redirects to login when setup is not required any more", async () => {
    mockFetch({ "GET /api/auth/status": () => ({ setup_required: false }) });
    renderWithProviders(<AppWithProbe />, { route: "/setup" });
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/login"));
  });

  it("takes the setup code from the link in the log", async () => {
    mockFetch({ "GET /api/auth/status": () => ({ setup_required: true }) });
    renderWithProviders(<AppWithProbe />, { route: "/setup#0123abcd" });
    expect(((await screen.findByLabelText("Setup code")) as HTMLInputElement).value).toBe("0123abcd");
  });

  it("creates the account and enters the app", async () => {
    let setupDone = false;
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: !setupDone }),
      "GET /api/auth/me": () => me(),
      "POST /api/auth/setup": () => {
        setupDone = true;
        return me();
      },
    });
    const { queryClient } = renderWithProviders(<AppWithProbe />, { route: "/setup" });
    await screen.findByRole("heading", { name: "Create your account" });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ada" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.change(screen.getByLabelText("Setup code"), { target: { value: "0123abcd" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
    expect(queryClient.getQueryData(["me"])).toEqual(me());
    expect(queryClient.getQueryData(["auth-status"])).toEqual({ setup_required: false });
  });
});

describe("ownPath", () => {
  it.each([
    ["/playlists/3?x=1#y", "/playlists/3?x=1#y"],
    [null, "/"],
    ["https://evil.example/", "/"],
    ["//evil.example/", "/"],
    ["/\\evil.example/", "/"],
    ["/\t/evil.example/", "/"],
    ["javascript:alert(1)", "/"],
  ])("%s → %s", (next, expected) => {
    expect(ownPath(next)).toBe(expected);
  });
});
