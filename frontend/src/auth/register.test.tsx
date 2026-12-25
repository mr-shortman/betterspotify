import { cleanup, fireEvent, screen } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Me } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { RegisterPage } from "./RegisterPage";

function registeredUser(overrides: Partial<Me> = {}): Me {
  return {
    id: 3,
    username: "carol",
    role: "user",
    created_at: "2026-01-05T00:00:00Z",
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

/** Renders the register page next to a "/" probe so navigation can be observed. */
function renderRegister(route: string) {
  return renderWithProviders(
    <Routes>
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/" element={<h1>Home</h1>} />
    </Routes>,
    { route },
  );
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RegisterPage", () => {
  it("an invalid token shows the invite_invalid message and a link to the login", async () => {
    mockFetch({
      "GET /api/auth/invite/bad": () => errorResponse(404, "invite_invalid", "Invalid or expired invite"),
    });
    renderRegister("/register?token=bad");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "This invite link is invalid, used or expired.",
    );
    expect(screen.getByRole("link", { name: "Go to login" }).getAttribute("href")).toBe("/login");
    expect(screen.queryByLabelText("Username")).toBeNull();
  });

  it("a missing token shows the invalid-invite message too", async () => {
    mockFetch({});
    renderRegister("/register");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "This invite link is invalid, used or expired.",
    );
  });

  it("the valid flow posts username and password, sets me and navigates to /", async () => {
    const posts: unknown[] = [];
    mockFetch({
      "GET /api/auth/invite/good": () => ({ expires_at: "2026-01-12T00:00:00Z" }),
      "POST /api/auth/register": (init?: RequestInit) => {
        posts.push(JSON.parse(String(init?.body)));
        return registeredUser();
      },
    });
    renderRegister("/register?token=good");
    await screen.findByRole("heading", { name: "Create account" });
    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "carol" } });
    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "secret1234" } });
    fireEvent.change(await screen.findByLabelText("Repeat password"), { target: { value: "secret1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Register" }));

    await screen.findByRole("heading", { name: "Home" });
    expect(posts).toEqual([{ username: "carol", password: "secret1234" }]);
  });

  it("mismatching passwords show an error and post nothing", async () => {
    const post = vi.fn(() => registeredUser());
    mockFetch({
      "GET /api/auth/invite/good": () => ({ expires_at: "2026-01-12T00:00:00Z" }),
      "POST /api/auth/register": post,
    });
    renderRegister("/register?token=good");
    await screen.findByRole("heading", { name: "Create account" });
    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "carol" } });
    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "secret1234" } });
    fireEvent.change(await screen.findByLabelText("Repeat password"), { target: { value: "secret13" } });
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    expect((await screen.findByRole("alert")).textContent).toContain("The passwords do not match.");
    expect(post).not.toHaveBeenCalled();
  });

  it("shows German texts when the locale is German", async () => {
    useLocale.setState({ locale: "de" });
    mockFetch({
      "GET /api/auth/invite/bad": () => errorResponse(404, "invite_invalid", "Invalid or expired invite"),
    });
    renderRegister("/register?token=bad");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Dieser Einladungslink ist ungültig, benutzt oder abgelaufen.",
    );
    expect(screen.getByRole("link", { name: "zur Anmeldung" })).toBeDefined();
  });
});