/** Artist names lead to the artist, also in cards and rows that play or open something else on click. */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlbumCard } from "../albums/AlbumCard";
import { TrackCard } from "../home/TrackCard";
import { TrackLine } from "../home/TrackLine";
import { useLocale } from "../i18n";
import type { Track, YtMusicTrack } from "../lib/types";
import { MiniPlayer } from "../player/MiniPlayer";
import { usePanels } from "../player/panelStore";
import { SidePanel } from "../player/SidePanel";
import { resetPlayer, usePlayer } from "../player/store";
import { renderWithProviders } from "../test/render";
import { SongList } from "../ytmusic/SongList";

function track(id: number): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: id + 10, name: `Artist ${id}` },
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
  };
}

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function location() {
  return screen.getByTestId("location").textContent;
}

beforeEach(() => {
  resetPlayer();
  usePanels.setState({ panel: null, fullOpen: false });
  useLocale.setState({ locale: "en" });
});

afterEach(cleanup);

describe("artist links", () => {
  it.each([
    ["card", TrackCard],
    ["line", TrackLine],
  ])("opens the artist from a track %s without playing", (_name, Component) => {
    const onPlay = vi.fn();
    renderWithProviders(
      <>
        <Component track={track(1)} onPlay={onPlay} />
        <LocationProbe />
      </>,
    );
    const link = screen.getByRole("link", { name: "Artist 1" });
    expect(link.closest("button")).toBeNull();
    fireEvent.click(link);
    expect(location()).toBe("/artists/11");
    expect(onPlay).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Song 1" }));
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it("has the album and the artist as separate links on an album card", () => {
    renderWithProviders(
      <AlbumCard
        album={{ id: 5, title: "Discovery", artist: { id: 3, name: "Daft Punk" }, year: 2001, track_count: 1, cover_youtube_id: null, favorite: false }}
      />,
    );
    const artist = screen.getByRole("link", { name: "Daft Punk" });
    expect(artist.getAttribute("href")).toBe("/artists/3");
    expect(artist.parentElement?.closest("a")).toBeNull();
    expect(screen.getByRole("link", { name: "Discovery" }).getAttribute("href")).toBe("/albums/5");
  });

  it("opens the artist from the mini player, not the full-screen player", () => {
    usePlayer.getState().playContext([track(1)], 0, { type: "tracks", id: null });
    const onOpen = vi.fn();
    renderWithProviders(
      <>
        <MiniPlayer onOpen={onOpen} />
        <LocationProbe />
      </>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Artist 1" }));
    expect(location()).toBe("/artists/11");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("opens the artist from the queue and closes the panel only where it covers the page", () => {
    usePlayer.getState().playContext([track(1), track(2)], 0, { type: "tracks", id: null });
    usePanels.setState({ panel: "queue" });
    renderWithProviders(
      <>
        <SidePanel />
        <LocationProbe />
      </>,
    );
    const panel = within(screen.getByRole("complementary", { name: "Queue" }));
    fireEvent.click(panel.getByRole("link", { name: "Artist 2" }));
    expect(location()).toBe("/artists/12");
    expect(usePlayer.getState().index).toBe(0);
    expect(usePanels.getState().panel).toBe("queue");

    vi.stubGlobal("innerWidth", 400);
    fireEvent.click(panel.getByRole("link", { name: "Artist 1" }));
    expect(location()).toBe("/artists/11");
    expect(usePanels.getState().panel).toBeNull();
    vi.unstubAllGlobals();
  });

  it("links the YouTube Music artists that have a page", () => {
    const song: YtMusicTrack = {
      youtube_id: "ytm00000001",
      title: "Get Lucky",
      artists: ["Daft Punk", "Guest"],
      artist_ids: ["UCdaft", null],
      album: "Random Access Memories",
      duration_s: 200,
      thumbnail_url: null,
      existing_track_id: null,
    };
    renderWithProviders(<SongList songs={[song]} />);
    expect(screen.getByRole("link", { name: "Daft Punk" }).getAttribute("href")).toBe("/ytmusic/artists/UCdaft");
    expect(screen.queryByRole("link", { name: "Guest" })).toBeNull();
    expect(screen.getByRole("listitem").textContent).toContain("Daft Punk, Guest · Random Access Memories");
  });
});
