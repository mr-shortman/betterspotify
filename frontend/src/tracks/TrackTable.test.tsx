import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Track } from "../lib/types";
import { resetPlayer, usePlayer } from "../player/store";
import { mockFetch, renderWithProviders } from "../test/render";
import { useToast } from "../ui/Toast";
import { Cover } from "./Cover";
import { coverId } from "./coverId";
import { TrackTable } from "./TrackTable";

function track(overrides: Partial<Track> = {}): Track {
  return {
    id: 1,
    youtube_id: "vid00000001",
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: "Song A",
    artist: { id: 3, name: "Artist A" },
    album: { id: 4, title: "Album A" },
    year: null,
    duration_s: 185,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: true,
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

beforeEach(() => {
  useLocale.setState({ locale: "en" });
});

afterEach(cleanup);

describe("Cover", () => {
  it("renders a placeholder instead of an image without a cover", () => {
    const { container } = renderWithProviders(
      <Cover id={null} size={120} className="h-10 w-10" />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).toBeTruthy();
  });

  it("loads the cover URL when available", () => {
    const { container } = renderWithProviders(
      <Cover id="vid00000001" size={600} />,
    );
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("/api/covers/vid00000001?size=600");
  });

  it("knows the cover of a track that a device stored before covers had an id", () => {
    const old = { youtube_id: "vid00000001" };
    expect(coverId({ ...old, has_cover: true })).toBe("vid00000001");
    expect(coverId({ ...old, has_cover: false })).toBeNull();
    expect(coverId({ ...old, has_cover: true, cover_id: "chosen00001" })).toBe("chosen00001");
    expect(coverId({ ...old, has_cover: false, cover_id: null })).toBeNull();
  });
});

describe("TrackTable", () => {
  it("does not play a non-ready row and plays a ready row on double-click", () => {
    const onPlay = vi.fn();
    const pending = track({ id: 1, title: "Pending Song", status: "pending" });
    const ready = track({ id: 2, title: "Ready Song", youtube_id: "vid00000002" });
    renderWithProviders(<TrackTable tracks={[pending, ready]} onPlay={onPlay} />);

    const pendingRow = screen.getByText("Pending Song").closest("tr")!;
    expect(pendingRow.className).toContain("opacity-50");
    expect(screen.getByText("Pending")).toBeTruthy();
    fireEvent.doubleClick(pendingRow);
    expect(onPlay).not.toHaveBeenCalled();

    const readyRow = screen.getByText("Ready Song").closest("tr")!;
    fireEvent.doubleClick(readyRow);
    expect(onPlay).toHaveBeenCalledWith(ready, 1);
    fireEvent.keyDown(readyRow, { key: "Enter" });
    expect(onPlay).toHaveBeenCalledTimes(2);
  });

  describe("swiping", () => {
    function swipe(row: HTMLElement, x: number, y = 0, pointerType = "touch", end = fireEvent.pointerUp) {
      const init = { pointerId: 1, pointerType, isPrimary: true };
      fireEvent.pointerDown(row, { ...init, clientX: 50, clientY: 50 });
      fireEvent.pointerMove(row, { ...init, clientX: 50 + x / 2, clientY: 50 + y / 2 });
      fireEvent.pointerMove(row, { ...init, clientX: 50 + x, clientY: 50 + y });
      end(row, { ...init, clientX: 50 + x, clientY: 50 + y });
    }

    function row(status: Track["status"] = "ready") {
      const onPlay = vi.fn();
      renderWithProviders(<TrackTable tracks={[track({ status })]} onPlay={onPlay} />);
      return { row: screen.getByText("Song A").closest("tr")!, onPlay };
    }

    const queue = () => usePlayer.getState().queue.map((item) => item.id);

    beforeEach(() => {
      resetPlayer();
      useToast.setState({ messages: [] });
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(hover: none)" }));
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      resetPlayer();
    });

    it("to the right adds the track to the queue, says so and does not play it", () => {
      const { row: element, onPlay } = row();
      swipe(element, 90);
      fireEvent.click(element);
      expect(queue()).toEqual([1]);
      expect(useToast.getState().messages.map((toast) => toast.message)).toEqual(["Added “Song A” to the queue"]);
      expect(onPlay).not.toHaveBeenCalled();
      expect(element.style.transform).toBe("");
      // The next tap counts again.
      swipe(element, 0);
      fireEvent.click(element);
      expect(onPlay).toHaveBeenCalledTimes(1);
    });

    it("does nothing when it is too short, vertical, cancelled or done with the mouse", () => {
      const { row: element } = row();
      swipe(element, 60);
      swipe(element, 90, 120);
      swipe(element, -90);
      swipe(element, 90, 0, "touch", fireEvent.pointerCancel);
      swipe(element, 90, 0, "mouse");
      expect(queue()).toEqual([]);
    });

    it("does nothing with a track that is not ready", () => {
      swipe(row("pending").row, 90);
      expect(queue()).toEqual([]);
    });
  });

  it("links the artist and shows album, added and duration", () => {
    renderWithProviders(<TrackTable tracks={[track()]} onPlay={vi.fn()} />);
    const artist = screen.getByRole("link", { name: "Artist A" });
    expect(artist.getAttribute("href")).toBe("/artists/3");
    const album = screen.getByRole("link", { name: "Album A" });
    expect(album.getAttribute("href")).toBe("/albums/4");
    expect(screen.getByText("3:05")).toBeTruthy();
  });

  it("plays once when double-clicking the hover play button", () => {
    const onPlay = vi.fn();
    renderWithProviders(<TrackTable tracks={[track()]} onPlay={onPlay} />);
    const button = screen.getByRole("button", { name: "Play" });
    fireEvent.click(button, { detail: 1 });
    fireEvent.click(button, { detail: 2 });
    fireEvent.doubleClick(button);
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it("pauses and resumes the current track with its button instead of starting it again", () => {
    const onPlay = vi.fn();
    const current = track();
    usePlayer.setState({ queue: [current], index: 0, isPlaying: true, positionMs: 5000 });
    renderWithProviders(<TrackTable tracks={[current]} onPlay={onPlay} currentTrackId={current.id} />);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(usePlayer.getState().isPlaying).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(usePlayer.getState().isPlaying).toBe(true);
    expect(usePlayer.getState().positionMs).toBe(5000);
    expect(onPlay).not.toHaveBeenCalled();
    resetPlayer();
  });

  it("does not play the row when Enter is pressed on the artist link", () => {
    const onPlay = vi.fn();
    renderWithProviders(<TrackTable tracks={[track()]} onPlay={onPlay} />);
    const link = screen.getByRole("link", { name: "Artist A" });
    fireEvent.keyDown(link, { key: "Enter" });
    expect(onPlay).not.toHaveBeenCalled();
  });

  it("shows the translated error code as tooltip for failed tracks", () => {
    renderWithProviders(
      <TrackTable
        tracks={[track({ status: "failed", error_code: "video_private", title: "Broken" })]}
        onPlay={vi.fn()}
      />,
    );
    const badge = screen.getByText("Failed");
    expect(badge.getAttribute("title")).toBe("The video is private.");
  });
});

describe("TrackTable on touch devices", () => {
  function stubMatchMedia(matches: boolean) {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: matches && query === "(hover: none)",
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("plays a ready row once on a single tap and ignores interactive or pending targets", () => {
    mockFetch({ "PUT /api/likes/2": () => null });
    stubMatchMedia(true);
    const onPlay = vi.fn();
    const pending = track({ id: 1, title: "Pending Song", status: "pending" });
    const ready = track({ id: 2, title: "Ready Song", youtube_id: "vid00000002" });
    renderWithProviders(<TrackTable tracks={[pending, ready]} onPlay={onPlay} />);

    const pendingRow = screen.getByText("Pending Song").closest("tr")!;
    fireEvent.click(pendingRow);
    expect(onPlay).not.toHaveBeenCalled();

    const readyRow = screen.getByText("Ready Song").closest("tr")!;
    fireEvent.click(within(readyRow).getByRole("link", { name: "Artist A" }));
    expect(onPlay).not.toHaveBeenCalled();
    fireEvent.click(within(readyRow).getByRole("button", { name: "Like" }));
    expect(onPlay).not.toHaveBeenCalled();
    fireEvent.click(within(readyRow).getByRole("button", { name: "Track options" }));
    expect(onPlay).not.toHaveBeenCalled();

    fireEvent.click(readyRow);
    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(onPlay).toHaveBeenCalledWith(ready, 1);

    fireEvent.doubleClick(readyRow);
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it("does not play on a single mouse click and plays once on double click", () => {
    const onPlay = vi.fn();
    const ready = track();
    renderWithProviders(<TrackTable tracks={[ready]} onPlay={onPlay} />);
    const row = screen.getByText("Song A").closest("tr")!;
    fireEvent.click(row);
    expect(onPlay).not.toHaveBeenCalled();
    fireEvent.doubleClick(row);
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it("hides number, album and like below md, added below 2xl, and truncates titles", () => {
    renderWithProviders(<TrackTable tracks={[track()]} onPlay={vi.fn()} />);
    for (const [name, breakpoint] of [
      ["#", "md:table-cell"],
      ["Album", "md:table-cell"],
      ["Added", "2xl:table-cell"],
    ] as const) {
      expect(screen.getByText(name).className).toContain("hidden");
      expect(screen.getByText(name).className).toContain(breakpoint);
    }
    const row = screen.getByText("Song A").closest("tr")!;
    const cells = row.querySelectorAll("td");
    const hiddenCells = Array.from(cells).filter((cell) => /\bhidden\b/.test(cell.className));
    expect(hiddenCells).toHaveLength(4);
    for (const cell of hiddenCells) expect(cell.className).toMatch(/\b(md|2xl):table-cell/);
    const likeCell = screen.getByRole("button", { name: "Like" }).closest("td")!;
    expect(likeCell.className).toContain("hidden");
    expect(likeCell.className).toContain("md:table-cell");
    const durationCell = screen.getByText("3:05").closest("td")!;
    expect(durationCell.className).not.toContain("hidden");
    const actionsCell = cells[cells.length - 1]!;
    expect(actionsCell.contains(within(row).getByRole("button", { name: "Track options" }))).toBe(true);
    expect(actionsCell.className).not.toContain("hidden");
    const titleCell = screen.getByText("Song A").closest("td")!;
    expect(titleCell.className).toContain("w-full");
    expect(titleCell.className).toContain("max-w-0");
  });
});
