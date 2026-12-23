import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { mockFetch, renderWithProviders } from "../test/render";
import { AppSection } from "./AppSection";

const app = { version_code: 4, version_name: "2.1.0", size_bytes: 4_000_000 };
const agent = (value: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(value);

beforeEach(() => useLocale.setState({ locale: "en" }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AppSection", () => {
  it("offers the app of the server on Android phones", async () => {
    agent("Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/150");
    mockFetch({ "GET /api/apps/android": () => app });
    renderWithProviders(<AppSection />);
    const link = await screen.findByRole("link", { name: "Download version 2.1.0" });
    expect(link.getAttribute("href")).toBe("/api/apps/android/file");
    expect(screen.getByRole("heading", { name: "Install app" })).toBeTruthy();
  });

  it("does not ask for it anywhere else", () => {
    agent("Mozilla/5.0 (X11; Linux x86_64) Chrome/150");
    const asked = vi.fn(() => app);
    mockFetch({ "GET /api/apps/android": asked });
    renderWithProviders(<AppSection />);
    expect(asked).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Android app" })).toBeNull();
  });

  it("sends the users of the old app to the browser", async () => {
    vi.stubGlobal("betterspotifyApp", {});
    mockFetch({ "GET /api/apps/android": () => app });
    renderWithProviders(<AppSection />);
    expect(await screen.findByText(new RegExp(`Open ${window.location.origin} in the browser`))).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
