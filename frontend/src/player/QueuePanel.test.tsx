/** The "Next up" panel and the shuffle, repeat and queue buttons in the player bar. */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useLocale } from "../i18n";
import type { PlayerContext, Track } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { usePanels } from "./panelStore";
import { PlayerBar } from "./PlayerBar";
import { SidePanel } from "./SidePanel";
import { currentTrack, resetPlayer, usePlayer } from "./store";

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

function renderPlayer() {
  return renderWithProviders(
    <>
      <PlayerBar />
      <SidePanel />
    </>,
    { route: "/" },
  );
}

beforeEach(() => {
  resetPlayer();
  usePanels.setState({ panel: null, fullOpen: false });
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

  it("has a third mode for playlists and liked songs", () => {
    usePlayer.getState().playContext([track(1), track(2)], 0, { type: "liked", id: null });
    renderWithProviders(<PlayerBar />, { route: "/" });
    fireEvent.click(screen.getByRole("button", { name: "Shuffle" }));
    fireEvent.click(screen.getByRole("button", { name: "Shuffle" }));
    expect(usePlayer.getState()).toMatchObject({ shuffle: true, smartShuffle: true });
    expect(screen.getByRole("button", { name: "Smart Shuffle" }).getAttribute("aria-pressed")).toBe("true");

    // An album is mixed, but nothing is added to it.
    act(() => usePlayer.getState().playContext([track(1), track(2)], 0, { type: "album", id: 5 }));
    expect(usePlayer.getState().smartShuffle).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Shuffle" }));
    expect(usePlayer.getState()).toMatchObject({ shuffle: false, smartShuffle: false });
  });

  it("cycles the repeat modes and marks repeat one with a 1", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    renderWithProviders(<PlayerBar />, { route: "/" });
    const button = screen.getByRole("button", { name: "Repeat" });
    expect(button.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(button);
    expect(usePlayer.getState().repeat).toBe("all");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.querySelector(".lucide-repeat")).toBeTruthy();
    expect(button.textContent).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Repeat all" }));
    expect(usePlayer.getState().repeat).toBe("one");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.textContent).toBe("1");

    fireEvent.click(screen.getByRole("button", { name: "Repeat one" }));
    expect(usePlayer.getState().repeat).toBe("off");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.textContent).toBe("");
  });
});

describe("QueuePanel", () => {
  it("lists the current and upcoming tracks in order", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, ctx);
    renderPlayer();
    const panel = openQueue();

    expect(screen.getByText("Now playing")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next up" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Next from Library")).toBeTruthy();
    const rows = within(panel).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Song 2"),
      expect.stringContaining("Song 3"),
    ]);
    expect(within(panel).getByText("Song 1")).toBeTruthy();
  });

  it("shows what the user queued before the rest of the playlist", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, ctx);
    usePlayer.getState().addToQueue([track(8), track(9)]);
    renderPlayer();
    const panel = openQueue();
    const parts = () =>
      within(panel)
        .getAllByRole("list")
        .map((list) => within(list).getAllByRole("listitem").map((row) => row.textContent?.match(/Song \d/)?.[0]));
    expect(within(panel).getByText("Next in queue")).toBeTruthy();
    expect(within(panel).getByText("Next from Library")).toBeTruthy();
    expect(parts()).toEqual([["Song 8", "Song 9"], ["Song 2", "Song 3"]]);

    fireEvent.click(screen.getByRole("button", { name: "Play Song 3" }));
    expect(currentTrack(usePlayer.getState())?.id).toBe(3);
    expect(parts()).toEqual([["Song 8", "Song 9"]]);

    fireEvent.click(screen.getByRole("button", { name: "Clear queue" }));
    expect(within(panel).queryByText("Next in queue")).toBeNull();
    expect(within(panel).getByText("Nothing is queued next.")).toBeTruthy();
  });

  it("names the album the queue came from while a queued track of another one plays", () => {
    const album = (id: number, title: string) => ({ album: { id, title } }) as Partial<Track>;
    usePlayer.getState().playContext([track(1, album(1, "First")), track(2, album(1, "First"))], 0, {
      type: "album",
      id: 1,
    });
    usePlayer.getState().addToQueue([track(8, album(2, "Second"))]);
    usePlayer.getState().next();
    renderPlayer();
    openQueue();
    expect(currentTrack(usePlayer.getState())?.id).toBe(8);
    expect(screen.getByText("Next from First")).toBeTruthy();
  });

  it("removes an upcoming track with its remove button", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, ctx);
    renderPlayer();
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

  it("jumps to an upcoming track without losing the queue", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 0, ctx);
    usePlayer.setState({ isPlaying: false, positionMs: 5000 });
    renderPlayer();
    openQueue();
    fireEvent.click(screen.getByRole("button", { name: "Play Song 3" }));
    const state = usePlayer.getState();
    expect([state.index, state.isPlaying, state.positionMs]).toEqual([2, true, 0]);
    expect(state.queue.map((item) => item.id)).toEqual([1, 2, 3]);
  });

  it("marks suggestions and takes one into the playlist with a tap", async () => {
    const added: unknown[] = [];
    mockFetch({
      "GET /api/playlists": () => [{ id: 7, name: "Mix", can_add: true }],
      "POST /api/playlists/7/tracks": (init) => {
        added.push(JSON.parse(String(init?.body)));
        return {};
      },
    });
    usePlayer.setState({
      queue: [track(1), track(2), track(8)],
      originalQueue: [track(1), track(2)],
      index: 0,
      shuffle: true,
      smartShuffle: true,
      context: { type: "playlist", id: 7 },
    });
    renderPlayer();
    const panel = openQueue();
    expect(within(panel).getAllByText("Suggestion")).toHaveLength(1);
    fireEvent.click(await within(panel).findByRole("button", { name: "Add “Song 8” to “Mix”" }));
    await waitFor(() => expect(within(panel).queryByText("Suggestion")).toBeNull());
    expect(added).toEqual([{ track_ids: [8] }]);
    expect(usePlayer.getState().originalQueue?.map((item) => item.id)).toEqual([1, 2, 8]);
  });

  it("clears what follows and keeps the current track, also when shuffled", () => {
    usePlayer.getState().playContext([track(1), track(2), track(3)], 1, ctx);
    usePlayer.getState().setShuffle("on");
    renderPlayer();
    openQueue();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(currentTrack(usePlayer.getState())?.id).toBe(2);
    expect(usePlayer.getState().queue.at(-1)?.id).toBe(2);
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    usePlayer.getState().setShuffle("off");
    expect(currentTrack(usePlayer.getState())?.id).toBe(2);
  });

  it("switches to the devices in the same panel", () => {
    mockFetch({ "GET /api/devices": () => [] });
    renderPlayer();
    openQueue();
    fireEvent.click(screen.getByRole("button", { name: "Devices" }));
    expect(screen.getByRole("complementary", { name: "Devices" })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Queue" })).toBeNull();
  });

  it("shows the empty state when nothing is queued next", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    renderPlayer();
    const panel = openQueue();
    expect(within(panel).getByText("Nothing is queued next.")).toBeTruthy();
  });

  it("closes on Escape", () => {
    usePlayer.getState().playContext([track(1)], 0, ctx);
    renderPlayer();
    openQueue();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Queue" })).toBeNull();
  });

  it("uses German labels", () => {
    useLocale.setState({ locale: "de" });
    usePlayer.getState().playContext([track(1), track(2)], 0, ctx);
    renderPlayer();
    expect(screen.getByRole("button", { name: "Zufallswiedergabe" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Wiederholung" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Warteschlange" }));
    expect(screen.getByRole("complementary", { name: "Warteschlange" })).toBeTruthy();
    expect(screen.getByText("Läuft gerade")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Als Nächstes" })).toBeTruthy();
    expect(screen.getByText("Weiter mit Bibliothek")).toBeTruthy();
  });
});