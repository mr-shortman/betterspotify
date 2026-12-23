import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { PlayerContext, Track } from "../lib/types";
import { FullscreenPlayer } from "../player/FullscreenPlayer";
import { MiniPlayer } from "../player/MiniPlayer";
import { resetPlayer, usePlayer } from "../player/store";
import { MobileTabBar } from "./MobileTabBar";
import { mockFetch, renderWithProviders } from "../test/render";

function track(id: number, overrides: Partial<Track> = {}): Track {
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
    ...overrides,
  };
}

const ctx: PlayerContext = { type: "tracks", id: null };

beforeEach(() => {
  resetPlayer();
  useLocale.setState({ locale: "en" });
});

afterEach(cleanup);

describe("MiniPlayer", () => {
  it("renders nothing without a current track", () => {
    const { container } = renderWithProviders(<MiniPlayer onOpen={vi.fn()} />, { route: "/" });
    expect(container.innerHTML).toBe("");
  });

  it("opens the full-screen player on tap and on swipe up", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const onOpen = vi.fn();
    const { container } = renderWithProviders(<MiniPlayer onOpen={onOpen} />, { route: "/" });
    fireEvent.click(screen.getByText("Song 1"));
    expect(onOpen).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(container.firstChild as HTMLElement, { clientY: 300 });
    fireEvent.pointerMove(container.firstChild as HTMLElement, { clientY: 240 });
    fireEvent.pointerUp(container.firstChild as HTMLElement, { clientY: 240 });
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("ignores a cancelled gesture: a later pointer move does not open", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const onOpen = vi.fn();
    const { container } = renderWithProviders(<MiniPlayer onOpen={onOpen} />, { route: "/" });
    fireEvent.pointerDown(container.firstChild as HTMLElement, { clientY: 300 });
    fireEvent.pointerCancel(window, { clientY: 300 });
    fireEvent.pointerMove(window, { clientY: 200 });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("toggles playback with the play button without opening", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const onOpen = vi.fn();
    renderWithProviders(<MiniPlayer onOpen={onOpen} />, { route: "/" });
    expect(usePlayer.getState().isPlaying).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(usePlayer.getState().isPlaying).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("uses German labels", () => {
    useLocale.setState({ locale: "de" });
    usePlayer.getState().playContext([track(1)], 0, ctx);
    renderWithProviders(<MiniPlayer onOpen={vi.fn()} />, { route: "/" });
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(screen.getByRole("button", { name: "Abspielen" })).toBeTruthy();
  });
});

describe("FullscreenPlayer", () => {
  it("closes on the close button and on Escape", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const onClose = vi.fn();
    renderWithProviders(<FullscreenPlayer open onClose={onClose} />, { route: "/" });
    fireEvent.click(screen.getByRole("button", { name: "Close player" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("shows cover, title, artist and controls", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    renderWithProviders(<FullscreenPlayer open onClose={vi.fn()} />, { route: "/" });
    expect(screen.getByRole("dialog", { name: "Player" })).toBeTruthy();
    expect(screen.getByText("Song 1")).toBeTruthy();
    const artist = screen.getByRole("link", { name: "Artist 1" });
    expect(artist.getAttribute("href")).toBe("/artists/3");
    expect(screen.getByRole("slider", { name: "Seek" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Shuffle" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Queue" })).toBeTruthy();
  });

  it("respects the top and bottom safe areas", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const { container } = renderWithProviders(<FullscreenPlayer open onClose={vi.fn()} />, { route: "/" });
    const root = container.firstChild as HTMLElement;
    expect((root.firstElementChild as HTMLElement).className).toContain("safe-area-inset-top");
    expect(container.querySelector("[class*='safe-area-inset-bottom']")).toBeTruthy();
  });

  it("closes when the artist link is clicked", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const onClose = vi.fn();
    renderWithProviders(<FullscreenPlayer open onClose={onClose} />, { route: "/" });
    fireEvent.click(screen.getByRole("link", { name: "Artist 1" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on a swipe down of more than 80 px on the cover area", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const onClose = vi.fn();
    const { container } = renderWithProviders(<FullscreenPlayer open onClose={onClose} />, { route: "/" });
    const coverArea = container.querySelector('[class*="max-w-"]') as HTMLElement;
    fireEvent.pointerDown(coverArea, { clientY: 200 });
    fireEvent.pointerMove(coverArea, { clientY: 260 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerMove(coverArea, { clientY: 290 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on a swipe down of more than 80 px starting on the close button", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const onClose = vi.fn();
    renderWithProviders(<FullscreenPlayer open onClose={onClose} />, { route: "/" });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Close player" }), { clientY: 100 });
    fireEvent.pointerMove(screen.getByText("Song 1"), { clientY: 190 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores a cancelled gesture: a later pointer move does not close", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const onClose = vi.fn();
    const { container } = renderWithProviders(<FullscreenPlayer open onClose={onClose} />, { route: "/" });
    const coverArea = container.querySelector('[class*="max-w-"]') as HTMLElement;
    fireEvent.pointerDown(coverArea, { clientY: 200 });
    fireEvent.pointerCancel(window, { clientY: 200 });
    fireEvent.pointerMove(window, { clientY: 300 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("uses German labels", () => {
    useLocale.setState({ locale: "de" });
    usePlayer.getState().playContext([track(1)], 0, ctx);
    renderWithProviders(<FullscreenPlayer open onClose={vi.fn()} />, { route: "/" });
    expect(screen.getByRole("button", { name: "Player schließen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Zufallswiedergabe" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Warteschlange" })).toBeTruthy();
  });
});

describe("FullscreenPlayer likes", () => {
  it("likes the current track and shows it at once", async () => {
    let puts = 0;
    mockFetch({
      "PUT /api/likes/1": () => {
        puts += 1;
        return null;
      },
    });
    usePlayer.getState().playContext([track(1)], 0, ctx);
    renderWithProviders(<FullscreenPlayer open onClose={vi.fn()} />, { route: "/" });
    fireEvent.click(screen.getByRole("button", { name: "Like" }));
    const liked = await screen.findByRole("button", { name: "Remove from liked songs" });
    expect(liked.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(puts).toBe(1));
  });
});

describe("MobileTabBar", () => {
  it("links to home, search and library", () => {
    renderWithProviders(<MobileTabBar />, { route: "/" });
    const nav = screen.getByRole("navigation");
    expect(within(nav).getByRole("link", { name: "Home" }).getAttribute("href")).toBe("/");
    expect(within(nav).getByRole("link", { name: "Search" }).getAttribute("href")).toBe("/search");
    expect(within(nav).getByRole("link", { name: "Library" }).getAttribute("href")).toBe("/library");
    expect(within(nav).getAllByRole("link")).toHaveLength(3);
  });

  it("shows German labels", () => {
    useLocale.setState({ locale: "de" });
    renderWithProviders(<MobileTabBar />, { route: "/" });
    const nav = screen.getByRole("navigation");
    expect(within(nav).getByRole("link", { name: "Start" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Suchen" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Bibliothek" })).toBeTruthy();
  });
});