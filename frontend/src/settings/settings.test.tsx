import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Me, SessionInfo } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { SettingsPage } from "./SettingsPage";

const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1";

function me(overrides: Partial<Me> = {}): Me {
  return {
    id: 1,
    username: "ada",
    role: "admin",
    created_at: "2026-01-01T00:00:00Z",
    locale: null,
    theme: "dark",
    normalize_volume: true,
    ...overrides,
  };
}

function session(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: "s1",
    user_agent: FIREFOX_LINUX,
    created_at: "2026-01-01T00:00:00Z",
    last_seen_at: "2026-01-02T12:00:00Z",
    current: false,
    ...overrides,
  };
}

function errorResponse(status: number, code: string, message: string) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function patchRecorder(patches: unknown[], result: Partial<Me>) {
  return (init?: RequestInit) => {
    patches.push(JSON.parse(String(init?.body)));
    return me(result);
  };
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  document.documentElement.classList.remove("light", "dark");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SettingsPage", () => {
  it("switching the theme to Light sets the html class and saves it", async () => {
    const patches: unknown[] = [];
    mockFetch({
      "GET /api/auth/me": () => me(),
      "GET /api/me/sessions": () => [],
      "PATCH /api/me": patchRecorder(patches, { theme: "light" }),
    });
    renderWithProviders(<SettingsPage />, { route: "/settings" });
    await screen.findByRole("heading", { name: "Settings" });
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    await waitFor(() => expect(document.documentElement.classList.contains("light")).toBe(true));
    expect(patches).toEqual([{ theme: "light" }]);
  });

  it("choosing Deutsch switches the texts at once and saves the locale", async () => {
    const patches: unknown[] = [];
    mockFetch({
      "GET /api/auth/me": () => me(),
      "GET /api/me/sessions": () => [],
      "PATCH /api/me": patchRecorder(patches, { locale: "de" }),
    });
    renderWithProviders(<SettingsPage />, { route: "/settings" });
    await screen.findByRole("heading", { name: "Settings" });
    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "de" } });
    await screen.findByRole("heading", { name: "Einstellungen" });
    expect(patches).toEqual([{ locale: "de" }]);
  });

  it("shows the German texts when the locale is German", async () => {
    useLocale.setState({ locale: "de" });
    mockFetch({
      "GET /api/auth/me": () => me({ locale: "de" }),
      "GET /api/me/sessions": () => [],
    });
    renderWithProviders(<SettingsPage />, { route: "/settings" });
    await screen.findByRole("heading", { name: "Einstellungen" });
    expect(screen.getByText("Lautstärke normalisieren")).toBeDefined();
    expect(screen.getByText("Aktive Sitzungen")).toBeDefined();
  });

  it("a mismatching password shows an error and sends nothing", async () => {
    const post = vi.fn(() => new Response(null, { status: 204 }));
    mockFetch({
      "GET /api/auth/me": () => me(),
      "GET /api/me/sessions": () => [],
      "POST /api/me/password": post,
    });
    renderWithProviders(<SettingsPage />, { route: "/settings" });
    await screen.findByRole("heading", { name: "Settings" });
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "secret1" } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "abcdefgh" } });
    fireEvent.change(screen.getByLabelText("Repeat new password"), { target: { value: "abcdefg" } });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The new passwords do not match.");
    expect(post).not.toHaveBeenCalled();
  });

  it("a wrong current password shows the translated error and a success shows the message", async () => {
    const post = vi.fn(() => errorResponse(403, "wrong_password", "Current password is wrong"));
    let sessionCalls = 0;
    mockFetch({
      "GET /api/auth/me": () => me(),
      "GET /api/me/sessions": () => {
        sessionCalls += 1;
        const all = [
          session({ id: "current", current: true }),
          session({ id: "other", user_agent: SAFARI_IPHONE }),
        ];
        // The server revokes every other session on a password change, so refetches list only the current one.
        return sessionCalls === 1 ? all : [session({ id: "current", current: true })];
      },
      "POST /api/me/password": post,
    });
    renderWithProviders(<SettingsPage />, { route: "/settings" });
    await screen.findByRole("heading", { name: "Settings" });
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "wrong" } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "abcdefgh" } });
    fireEvent.change(screen.getByLabelText("Repeat new password"), { target: { value: "abcdefgh" } });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByText("The current password is wrong.")).toBeDefined();

    post.mockImplementation(() => new Response(null, { status: 204 }));
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "secret1" } });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByText("Password changed.")).toBeDefined();

    // The revoked sessions must disappear from the list after the refetch.
    await waitFor(() => expect(screen.queryByText("Safari on iPhone")).toBeNull());
    expect(screen.queryAllByRole("button", { name: "Sign out" })).toHaveLength(0);
    expect(sessionCalls).toBeGreaterThanOrEqual(2);
  });

  it("the current session has no sign-out button; another session's button revokes it", async () => {
    const remove = vi.fn(() => new Response(null, { status: 204 }));
    mockFetch({
      "GET /api/auth/me": () => me(),
      "GET /api/me/sessions": () => [
        session({ id: "current", current: true }),
        session({ id: "other", user_agent: SAFARI_IPHONE }),
      ],
      "DELETE /api/me/sessions/other": remove,
    });
    renderWithProviders(<SettingsPage />, { route: "/settings" });
    await screen.findByText("Firefox on Linux");
    expect(await screen.findByText("Safari on iPhone")).toBeDefined();
    expect(screen.getByText("This device")).toBeDefined();
    const buttons = screen.getAllByRole("button", { name: "Sign out" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    await waitFor(() => expect(remove).toHaveBeenCalled());
  });
});