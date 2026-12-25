import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { useLocale } from "../i18n";
import type { AdminStats, AdminUser, Invite, Me } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { AdminPage } from "./AdminPage";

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

function adminUser(overrides: Partial<AdminUser> = {}): AdminUser {
  return {
    id: 2,
    username: "bob",
    role: "user",
    created_at: "2026-01-02T00:00:00Z",
    track_count: 3,
    ...overrides,
  };
}

function stats(overrides: Partial<AdminStats> = {}): AdminStats {
  return {
    tracks: { total: 10, ready: 8, failed: 1, pending: 1 },
    users: 2,
    storage: {
      audio_bytes: 1536,
      covers_bytes: 2048,
      db_bytes: 4096,
      backups_bytes: 0,
      disk_free_bytes: 50 * 1024 ** 3,
      disk_total_bytes: 100 * 1024 ** 3,
    },
    ytdlp: {
      version: "2024.01.01",
      updates_enabled: true,
      last_check_at: "2026-01-02T10:00:00Z",
      last_update_at: null,
      restart_pending: false,
    },
    last_download_success_at: "2026-01-03T12:00:00Z",
    last_backup_at: null,
    cookies: { present: false, uploaded_at: null },
    config: { max_parallel_downloads: 2, public_url: "https://music.example" },
    jobs_active: 0,
    ...overrides,
  };
}

function invite(overrides: Partial<Invite> = {}): Invite {
  return {
    token: "tok123",
    url: "https://music.example/register?token=tok123",
    created_at: "2026-01-04T00:00:00Z",
    expires_at: "2026-01-11T00:00:00Z",
    ...overrides,
  };
}

function errorResponse(status: number, code: string, message: string) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubClipboard(writeText: Mock) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

const baseHandlers = {
  "GET /api/auth/me": () => me(),
  "GET /api/admin/stats": () => stats(),
  "GET /api/users": () => [
    adminUser({ id: 1, username: "ada", role: "admin", track_count: 5 }),
    adminUser(),
  ],
  "GET /api/invites": () => [],
  "GET /api/import/jobs": () => [],
  "GET /api/analyzers": () => ({ analyzers: [], progress: [] }),
};

beforeEach(() => {
  useLocale.setState({ locale: "en" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (navigator as { clipboard?: unknown }).clipboard;
});

describe("AdminPage", () => {
  it("shows the admin headings and storage sizes in a human-readable form", async () => {
    mockFetch(baseHandlers);
    renderWithProviders(<AdminPage />, { route: "/admin" });
    await screen.findByRole("heading", { name: "Users" });
    expect(await screen.findByText("Users")).toBeDefined();
    expect(await screen.findByText("Invites")).toBeDefined();
    expect(await screen.findByText("Storage")).toBeDefined();
    // 1536 audio bytes and 2048 cover bytes are formatted with formatBytes.
    expect(await screen.findByText("1.5 KB")).toBeDefined();
    expect(await screen.findByText("2.0 KB")).toBeDefined();
    expect(await screen.findByRole("progressbar")).toBeDefined();
    expect(await screen.findByText("All imports")).toBeDefined();
  });

  it("shows German texts when the locale is German", async () => {
    useLocale.setState({ locale: "de" });
    mockFetch(baseHandlers);
    renderWithProviders(<AdminPage />, { route: "/admin" });
    await screen.findByRole("heading", { name: "Nutzer" });
    expect(await screen.findByText("Nutzer")).toBeDefined();
    expect(await screen.findByText("Einladungen")).toBeDefined();
    expect(await screen.findByText("Speicher")).toBeDefined();
  });

  it("changing a role sends PATCH /api/users/{id} with the new role", async () => {
    const patches: unknown[] = [];
    mockFetch({
      ...baseHandlers,
      "PATCH /api/users/2": (init?: RequestInit) => {
        patches.push(JSON.parse(String(init?.body)));
        return adminUser({ role: "admin" });
      },
    });
    renderWithProviders(<AdminPage />, { route: "/admin" });
    await screen.findByRole("heading", { name: "Users" });
    fireEvent.change(await screen.findByLabelText("Role: bob"), { target: { value: "admin" } });
    await waitFor(() => expect(patches).toEqual([{ role: "admin" }]));
  });

  it("a 409 last_admin on a role change shows the translated text", async () => {
    mockFetch({
      ...baseHandlers,
      "PATCH /api/users/1": () => errorResponse(409, "last_admin", "The last admin cannot be demoted"),
    });
    renderWithProviders(<AdminPage />, { route: "/admin" });
    await screen.findByRole("heading", { name: "Users" });
    fireEvent.change(await screen.findByLabelText("Role: ada"), { target: { value: "user" } });
    expect((await screen.findByRole("alert")).textContent).toContain("There must be at least one admin.");
  });

  it("the admin's own row has no delete button; deleting another user asks first", async () => {
    const remove = vi.fn(() => new Response(null, { status: 204 }));
    mockFetch({ ...baseHandlers, "DELETE /api/users/2": remove });
    renderWithProviders(<AdminPage />, { route: "/admin" });
    await screen.findByRole("heading", { name: "Users" });
    expect(screen.queryAllByRole("button", { name: "Delete: ada" })).toHaveLength(0);
    fireEvent.click(await screen.findByRole("button", { name: "Delete: bob" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("playlists, likes and history are deleted");
    expect(dialog.textContent).toContain("imported tracks stay");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(remove).toHaveBeenCalled());
  });

  it("creating an invite shows its URL and Copy writes it to the clipboard", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    stubClipboard(writeText);
    mockFetch({ ...baseHandlers, "POST /api/invites": () => invite() });
    renderWithProviders(<AdminPage />, { route: "/admin" });
    await screen.findByRole("heading", { name: "Users" });
    fireEvent.click(await screen.findByRole("button", { name: "Create invite" }));

    const input = (await screen.findByLabelText("Invite link")) as HTMLInputElement;
    expect(screen.getByRole("img", { name: "QR code of the invite link" })).toBeTruthy();
    expect(input.value).toBe("https://music.example/register?token=tok123");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://music.example/register?token=tok123"));
    expect(await screen.findByText("Copied.")).toBeDefined();
  });

  it("a failing clipboard falls back to selecting the input text", async () => {
    const writeText = vi.fn(() => Promise.reject(new Error("denied")));
    stubClipboard(writeText);
    mockFetch({ ...baseHandlers, "POST /api/invites": () => invite() });
    renderWithProviders(<AdminPage />, { route: "/admin" });
    await screen.findByRole("heading", { name: "Users" });
    fireEvent.click(await screen.findByRole("button", { name: "Create invite" }));
    const input = (await screen.findByLabelText("Invite link")) as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Press Ctrl+C to copy")).toBeDefined();
    expect(input.selectionEnd! - input.selectionStart!).toBe(input.value.length);
  });

  it("a missing clipboard API falls back to selecting the input text", async () => {
    delete (navigator as { clipboard?: unknown }).clipboard;
    mockFetch({ ...baseHandlers, "POST /api/invites": () => invite() });
    renderWithProviders(<AdminPage />, { route: "/admin" });
    await screen.findByRole("heading", { name: "Users" });
    fireEvent.click(await screen.findByRole("button", { name: "Create invite" }));
    const input = (await screen.findByLabelText("Invite link")) as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Press Ctrl+C to copy")).toBeDefined();
    expect(input.selectionEnd! - input.selectionStart!).toBe(input.value.length);
  });

  it("a failing revoke shows the translated invite_invalid error", async () => {
    mockFetch({
      ...baseHandlers,
      "GET /api/invites": () => [invite()],
      "DELETE /api/invites/tok123": () => errorResponse(404, "invite_invalid", "The invite is invalid"),
    });
    renderWithProviders(<AdminPage />, { route: "/admin" });
    await screen.findByRole("heading", { name: "Users" });
    fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "This invite link is invalid, used or expired.",
    );
  });

  it("explains how to update yt-dlp on a read-only server", async () => {
    mockFetch({
      ...baseHandlers,
      "GET /api/admin/stats": () => stats({ ytdlp: { ...stats().ytdlp, updates_enabled: false } }),
    });
    renderWithProviders(<AdminPage />, { route: "/admin" });
    expect(await screen.findByText("Update yt-dlp when you update the server.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Update yt-dlp" })).toBeNull();
  });

  it("updating yt-dlp shows the old and new version and the restart note", async () => {
    mockFetch({
      ...baseHandlers,
      "POST /api/admin/ytdlp/update": () => ({
        old_version: "2024.01.01",
        new_version: "2024.02.01",
        restart_pending: true,
      }),
    });
    renderWithProviders(<AdminPage />, { route: "/admin" });
    await screen.findByRole("heading", { name: "Users" });
    expect(await screen.findByText("2024.01.01")).toBeDefined();
    fireEvent.click(await screen.findByRole("button", { name: "Update yt-dlp" }));
    expect(await screen.findByText("2024.01.01 → 2024.02.01")).toBeDefined();
    expect(
      screen.getByText("The server restarts when running downloads are finished."),
    ).toBeDefined();
  });

  it("uploading cookies sends the file as FormData and removing deletes them", async () => {
    let uploaded: FormData | undefined;
    const remove = vi.fn(() => new Response(null, { status: 204 }));
    mockFetch({
      ...baseHandlers,
      "GET /api/admin/stats": () => stats({ cookies: { present: true, uploaded_at: "2026-01-04T00:00:00Z" } }),
      "PUT /api/admin/cookies": (init?: RequestInit) => {
        uploaded = init?.body as FormData;
        return new Response(null, { status: 204 });
      },
      "DELETE /api/admin/cookies": remove,
    });
    renderWithProviders(<AdminPage />, { route: "/admin" });
    await screen.findByText("cookies.txt is uploaded.");
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.accept).toBe(".txt,text/plain");
    const file = new File(["# Netscape HTTP Cookie File"], "cookies.txt", { type: "text/plain" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(uploaded?.get("file")).toBe(file));
    fireEvent.click(await screen.findByRole("button", { name: "Remove cookies.txt" }));
    await waitFor(() => expect(remove).toHaveBeenCalled());
  });
});
