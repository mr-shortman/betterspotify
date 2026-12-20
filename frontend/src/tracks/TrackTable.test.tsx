import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Track } from "../lib/types";
import { renderWithProviders } from "../test/render";
import { Cover } from "./Cover";
import { TrackTable } from "./TrackTable";

function track(overrides: Partial<Track> = {}): Track {
  return {
    id: 1,
    youtube_id: "vid00000001",
    title: "Song A",
    artist: { id: 3, name: "Artist A" },
    album: { id: 4, title: "Album A" },
    year: null,
    duration_s: 185,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: true,
    gain_db: null,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    liked: false,
    can_delete: false,
    ...overrides,
  };
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
});

afterEach(cleanup);

describe("Cover", () => {
  it("renders a placeholder instead of an image when hasCover is false", () => {
    const { container } = renderWithProviders(
      <Cover youtubeId="vid00000001" hasCover={false} size={120} className="h-10 w-10" />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).toBeTruthy();
  });

  it("loads the cover URL when available", () => {
    const { container } = renderWithProviders(
      <Cover youtubeId="vid00000001" hasCover size={600} />,
    );
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("/api/covers/vid00000001?size=600");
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
