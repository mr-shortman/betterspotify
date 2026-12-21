/** Task 035: queue panel and the shuffle, repeat and queue buttons in the player bar. */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useLocale } from "../i18n";
import type { PlayerContext, Track } from "../lib/types";
import { renderWithProviders } from "../test/render";
import { PlayerBar } from "./PlayerBar";
import { resetPlayer, usePlayer } from "./store";

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    title: `Song ${id}`,
    artist: { id: 3, name: `Artist ${id}` },
    album: null,
    year: null,
    duration_s: 180,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: false,
    gain_db: null,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    liked: false,
    can_delete: false,
    ...overrides,
  };
}

const ctx: PlayerContext = { type: "tracks", id: null };

beforeEach(() => {
  resetPlayer();
  useLocale.setState({ locale: "en" });
});

afterEach(cleanup);

function openQueue() {
  fireEvent.click(screen.getByRole("button", { name: "Queue" }));
  return screen.getByRole("complementary", { name: "Queue" });
}

describe("PlayerBar shuffle and repeat", () => {
  it("toggles shuffle on the store", () => {
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    renderWithProviders(<PlayerBar />, { route: "/" });
    const button = screen.getByRole("button", { name: "Shuffle" });
    fireEvent.click(button);
    expect(usePlayer.getState().shuffle).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Shuffle" }));
    expect(usePlayer.getState().shuffle).toBe(false);
  });

  it("cycles the repeat modes and shows the Repeat1 icon for one", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    const { container } = renderWithProviders(<PlayerBar />, { route: "/" });

    fireEvent.click(screen.getByRole("button", { name: "Repeat" }));
    expect(usePlayer.getState().repeat).toBe("all");
    expect(container.querySelector(".lucide-repeat")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Repeat all" }));
    expect(usePlayer.getState().repeat).toBe("one");
    expect(container.querySelector(".lucide-repeat-1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Repeat one" }));
    expect(usePlayer.getState().repeat).toBe("off");
  });
});

describe("QueuePanel", () => {
  it("lists the current and upcoming tracks in order", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, ctx);
    renderWithProviders(<PlayerBar />, { route: "/" });
    const panel = openQueue();

    expect(screen.getByText("Now playing")).toBeTruthy();
    expect(screen.getByText("Next up")).toBeTruthy();
    const rows = within(panel).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Song 2"),
      expect.stringContaining("Song 3"),
    ]);
    expect(within(panel).getByText("Song 1")).toBeTruthy();
  });

  it("removes an upcoming track with its remove button", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, ctx);
    renderWithProviders(<PlayerBar />, { route: "/" });
    const panel = openQueue();

    const [row] = within(panel).getAllByRole("listitem");
    expect(row).toBeTruthy();
    if (!row) return;
    fireEvent.click(within(row).getByRole("button", { name: "Remove from queue" }));
    expect(usePlayer.getState().queue.map((item) => item.id)).toEqual([1, 3]);
    const rows = within(panel).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent ?? "").toContain("Song 3");
  });

  it("shows the empty state when nothing is queued next", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    renderWithProviders(<PlayerBar />, { route: "/" });
    const panel = openQueue();
    expect(within(panel).getByText("Nothing is queued next.")).toBeTruthy();
  });

  it("closes on Escape", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    renderWithProviders(<PlayerBar />, { route: "/" });
    openQueue();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Queue" })).toBeNull();
  });

  it("uses German labels", () => {
    useLocale.setState({ locale: "de" });
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    renderWithProviders(<PlayerBar />, { route: "/" });
    expect(screen.getByRole("button", { name: "Zufallswiedergabe" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Wiederholung" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Warteschlange" }));
    expect(screen.getByRole("complementary", { name: "Warteschlange" })).toBeTruthy();
    expect(screen.getByText("Läuft gerade")).toBeTruthy();
    expect(screen.getByText("Als Nächstes")).toBeTruthy();
  });
});