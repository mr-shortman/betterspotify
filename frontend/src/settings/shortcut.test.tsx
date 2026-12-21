import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { useLocale } from "../i18n";
import type { ApiToken, ApiTokenCreated } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { ShortcutSection } from "./ShortcutSection";

function token(overrides: Partial<ApiToken> = {}): ApiToken {
  return {
    id: 1,
    name: "iPhone",
    created_at: "2026-01-01T00:00:00Z",
    last_used_at: null,
    ...overrides,
  };
}

function createdToken(overrides: Partial<ApiTokenCreated> = {}): ApiTokenCreated {
  return { ...token(), token: "bs_secret-token", ...overrides };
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

beforeEach(() => {
  useLocale.setState({ locale: "en" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (navigator as { clipboard?: unknown }).clipboard;
});

describe("ShortcutSection", () => {
  it("creating a token posts its name, shows the token once, refreshes the list and forgets it on reopen", async () => {
    const posts: unknown[] = [];
    let listCalls = 0;
    const listHandler = () => {
      listCalls += 1;
      return listCalls === 1 ? [] : [token()];
    };
    mockFetch({
      "GET /api/me/tokens": listHandler,
      "POST /api/me/tokens": (init?: RequestInit) => {
        posts.push(JSON.parse(String(init?.body)));
        return createdToken();
      },
    });
    const first = renderWithProviders(<ShortcutSection />);
    fireEvent.change(await screen.findByLabelText("Token name"), { target: { value: "My iPhone" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    const tokenInput = (await screen.findByLabelText("Token")) as HTMLInputElement;
    expect(posts).toEqual([{ name: "My iPhone" }]);
    expect(tokenInput.value).toBe("bs_secret-token");
    expect(await screen.findByText("Copy it now. It is not shown again.")).toBeDefined();
    await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(2));
    expect(await screen.findByText("iPhone")).toBeDefined();
    expect(screen.getByText("Never used")).toBeDefined();
    expect(JSON.stringify(first.queryClient.getQueryCache().getAll().map((q) => q.state.data))).not.toContain(
      "bs_secret-token",
    );

    first.unmount();
    mockFetch({ "GET /api/me/tokens": () => [token()] });
    renderWithProviders(<ShortcutSection />);
    await screen.findByText("iPhone");
    expect(screen.queryByDisplayValue("bs_secret-token")).toBeNull();
    expect(screen.queryByText("Copy it now. It is not shown again.")).toBeNull();
  });

  it("Copy writes the token to the clipboard", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    stubClipboard(writeText);
    mockFetch({
      "GET /api/me/tokens": () => [],
      "POST /api/me/tokens": () => createdToken(),
    });
    renderWithProviders(<ShortcutSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Create token" }));
    await screen.findByLabelText("Token");
    const copyButtons = screen.getAllByRole("button", { name: "Copy" });
    fireEvent.click(copyButtons[0]!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("bs_secret-token"));
    expect(await screen.findByText("Copied.")).toBeDefined();
  });

  it("without navigator.clipboard the token is selected and the fallback hint appears", async () => {
    delete (navigator as { clipboard?: unknown }).clipboard;
    mockFetch({
      "GET /api/me/tokens": () => [],
      "POST /api/me/tokens": () => createdToken(),
    });
    renderWithProviders(<ShortcutSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Create token" }));
    const tokenInput = (await screen.findByLabelText("Token")) as HTMLInputElement;
    const copyButtons = screen.getAllByRole("button", { name: "Copy" });
    fireEvent.click(copyButtons[0]!);
    expect(await screen.findByText("Press Ctrl+C to copy")).toBeDefined();
    expect(tokenInput.selectionEnd! - tokenInput.selectionStart!).toBe(tokenInput.value.length);
  });

  it("the address input contains the current origin and can be copied", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    stubClipboard(writeText);
    mockFetch({ "GET /api/me/tokens": () => [] });
    renderWithProviders(<ShortcutSection />);
    const addressInput = (await screen.findByLabelText("Address")) as HTMLInputElement;
    expect(addressInput.value).toBe(`${window.location.origin}/api/shortcut/import`);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/api/shortcut/import`),
    );
  });

  it("delete asks first, then sends DELETE /api/me/tokens/{id}", async () => {
    const remove = vi.fn(() => new Response(null, { status: 204 }));
    mockFetch({
      "GET /api/me/tokens": () => [token({ id: 7, name: "Old phone" })],
      "DELETE /api/me/tokens/7": remove,
    });
    renderWithProviders(<ShortcutSection />);
    const row = (await screen.findByText("Old phone")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Shortcuts with this token stop working.");
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(remove).toHaveBeenCalled());
  });

  it("shows the shortened token_not_found error on a failed delete", async () => {
    mockFetch({
      "GET /api/me/tokens": () => [token({ id: 7, name: "Old phone" })],
      "DELETE /api/me/tokens/7": () =>
        errorResponse(404, "token_not_found", "Token not found"),
    });
    renderWithProviders(<ShortcutSection />);
    const row = (await screen.findByText("Old phone")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Token not found.")).toBeDefined();
  });

  it("shows all seven instructions in English", async () => {
    mockFetch({ "GET /api/me/tokens": () => [] });
    renderWithProviders(<ShortcutSection />);
    expect(await screen.findByText("Share from the iPhone")).toBeDefined();
    expect(
      screen.getByText("With a shortcut you import a YouTube link from the share menu."),
    ).toBeDefined();
    expect(screen.getByText("How to build the shortcut")).toBeDefined();
    const steps = [
      'Open the Shortcuts app on the iPhone and create a new shortcut named "betterspotify".',
      'In its details turn on "Show in Share Sheet" and accept only URLs and text.',
      'Add the action "Get Contents of URL" and enter the address above. Method: POST.',
      'Add a header: key "Authorization", value "Bearer", a space, then your token.',
      'Request body: JSON, with a text field "url" whose value is "Shortcut Input".',
      'Add "Get Dictionary Value" for the key "title", then "Show Notification" with that value.',
      "In YouTube tap Share, then betterspotify. The iPhone must be connected to Tailscale.",
    ];
    for (const step of steps) expect(screen.getByText(step)).toBeDefined();
  });

  it("shows all seven instructions in German", async () => {
    useLocale.setState({ locale: "de" });
    mockFetch({ "GET /api/me/tokens": () => [token()] });
    renderWithProviders(<ShortcutSection />);
    expect(await screen.findByText("Teilen vom iPhone")).toBeDefined();
    expect(
      screen.getByText("Mit einem Kurzbefehl importierst du einen YouTube-Link aus dem Teilen-Menü."),
    ).toBeDefined();
    expect(screen.getByText("So baust du den Kurzbefehl")).toBeDefined();
    const steps = [
      "Öffne auf dem iPhone die App „Kurzbefehle“ und erstelle einen neuen Kurzbefehl namens „betterspotify“.",
      "Schalte in den Details „Im Share-Sheet anzeigen“ ein und akzeptiere nur URLs und Text.",
      "Füge die Aktion „Inhalte von URL abrufen“ hinzu und trage die Adresse von oben ein. Methode: POST.",
      "Füge einen Header hinzu: Schlüssel „Authorization“, Wert „Bearer“, ein Leerzeichen, dann dein Token.",
      "Haupttext der Anfrage: JSON, mit einem Textfeld „url“ und dem Wert „Kurzbefehleingabe“.",
      "Füge „Wörterbuchwert abrufen“ für den Schlüssel „title“ hinzu, danach „Mitteilung anzeigen“ mit diesem Wert.",
      "Tippe in YouTube auf Teilen und dann auf betterspotify. Das iPhone muss mit Tailscale verbunden sein.",
    ];
    for (const step of steps) expect(screen.getByText(step)).toBeDefined();
    expect(await screen.findByText("Nie genutzt")).toBeDefined();
  });
});
