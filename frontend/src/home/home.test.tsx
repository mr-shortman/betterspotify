import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Routes } from "react-router";
import { useLocale } from "../i18n";
import type { HomeData, Me, Playlist, Track } from "../lib/types";
import { resetPlayer, usePlayer } from "../player/store";
import { mockFetch, renderWithProviders } from "../test/render";
import { greetingKey } from "./greeting";
import { HomePage } from "./HomePage";

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 1, name: "Artist" },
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

function playlist(id: number, overrides: Partial<Playlist> = {}): Playlist {
  return {
    id,
    name: `Playlist ${id}`,
    description: "",
    visibility: "private",
    owner: { id: 1, username: "ada" },
    track_count: 2,
    duration_s: 300,
    cover_youtube_ids: [],
    has_custom_cover: false,
    followed: false,
    is_owner: true,
    can_add: true,
    can_reorder: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

function me(overrides: Partial<Me> = {}): Me {
  return {
    id: 1,
    username: "ada",
    role: "user",
    created_at: "2026-01-01T00:00:00Z",
    locale: null,
    theme: "dark",
    color: "cover",
    normalize_volume: true,
    crossfade_s: 0,
    import_private: false,
    analyze_private: false,
    show_radios: true,
    ...overrides,
  };
}

function homeData(overrides: Partial<HomeData> = {}): HomeData {
  return {
    recently_played: [],
    recently_added: [],
    playlists: [],
    rediscover: [],
    ...overrides,
  };
}

function mockHome(data: HomeData) {
  mockFetch({
    "GET /api/home": () => data,
    "GET /api/auth/me": () => me(),
  });
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  resetPlayer();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("greetingKey", () => {
  it("maps hours to morning, afternoon and evening", () => {
    expect(greetingKey(8)).toBe("morning");
    expect(greetingKey(14)).toBe("afternoon");
    expect(greetingKey(22)).toBe("evening");
    expect(greetingKey(3)).toBe("evening");
  });

  it("uses the documented bounds", () => {
    expect(greetingKey(5)).toBe("morning");
    expect(greetingKey(11)).toBe("morning");
    expect(greetingKey(12)).toBe("afternoon");
    expect(greetingKey(17)).toBe("afternoon");
    expect(greetingKey(18)).toBe("evening");
    expect(greetingKey(4)).toBe("evening");
  });
});

describe("HomePage", () => {
  it("greets the user by time of day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T08:00:00"));
    mockHome(homeData());
    renderWithProviders(<HomePage />);
    expect(await screen.findByText("Good morning")).toBeTruthy();
  });

  it("renders the shortcuts and the three rows", async () => {
    mockHome(
      homeData({
        recently_played: [track(1)],
        recently_added: [track(2), track(3)],
        playlists: [playlist(7)],
        rediscover: [track(4)],
      }),
    );
    renderWithProviders(<HomePage />);
    expect(await screen.findByText("Song 1")).toBeTruthy();
    expect(screen.getByText("Song 2")).toBeTruthy();
    expect(screen.getByText("Song 3")).toBeTruthy();
    expect(screen.getByText("Song 4")).toBeTruthy();
    expect(screen.getByText("Playlist 7")).toBeTruthy();
    expect(screen.getByText("Recently played")).toBeTruthy();
    expect(screen.getByText("Recently added")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Playlist 7" }).getAttribute("href")).toBe("/playlists/7");
    expect(screen.getByRole("link", { name: "Liked songs" }).getAttribute("href")).toBe("/library/liked");
    expect(screen.getByText("Haven't heard in a while")).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
      "Haven't heard in a while",
      "Recently added",
      "Recently played",
    ]);
  });

  it("hides rows without items when other rows have content", async () => {
    mockHome(homeData({ recently_added: [track(2)] }));
    renderWithProviders(<HomePage />);
    expect(await screen.findByText("Song 2")).toBeTruthy();
    expect(screen.getByText("Recently added")).toBeTruthy();
    expect(screen.queryByText("Recently played")).toBeNull();
    expect(screen.queryByText("Your playlists")).toBeNull();
    expect(screen.queryByText("Haven't heard in a while")).toBeNull();
    expect(screen.queryByText("Nothing here yet")).toBeNull();
  });

  it("hides rows without items and shows a welcome card when everything is empty", async () => {
    mockHome(homeData());
    renderWithProviders(<HomePage />);
    expect(await screen.findByText("Nothing here yet")).toBeTruthy();
    expect(screen.queryByText("Recently played")).toBeNull();
    expect(screen.queryByText("Recently added")).toBeNull();
    expect(screen.queryByText("Your playlists")).toBeNull();
    expect(screen.queryByText("Haven't heard in a while")).toBeNull();
  });

  it("navigates to the search from the welcome card", async () => {
    mockHome(homeData());
    renderWithProviders(
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/search" element={<div>Search marker</div>} />
      </Routes>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Find music" }));
    expect(await screen.findByText("Search marker")).toBeTruthy();
  });

  it("plays the clicked row from the clicked card", async () => {
    mockHome(
      homeData({
        recently_added: [track(2), track(3)],
      }),
    );
    renderWithProviders(<HomePage />);
    fireEvent.click(await screen.findByText("Song 3"));
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([2, 3]);
    expect(state.index).toBe(1);
    expect(state.context).toEqual({ type: "tracks", id: null });
    expect(state.isPlaying).toBe(true);
  });

  it("offers to go on with the loaded track and names where it comes from", async () => {
    mockFetch({
      "GET /api/home": () => homeData({ recently_added: [track(2)] }),
      "GET /api/playlists": () => [playlist(7, { name: "Road trip" })],
    });
    usePlayer.setState({ queue: [track(9)], index: 0, context: { type: "playlist", id: 7 } });
    renderWithProviders(<HomePage />);
    expect(await screen.findByText("Continue in Road trip")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(usePlayer.getState().isPlaying).toBe(true);
    expect(screen.getByText("Playing from Road trip")).toBeTruthy();
  });

  it("uses German texts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T08:00:00"));
    useLocale.setState({ locale: "de" });
    mockHome(
      homeData({
        recently_played: [track(1)],
        playlists: [playlist(7)],
      }),
    );
    renderWithProviders(<HomePage />);
    expect(await screen.findByText("Guten Morgen")).toBeTruthy();
    expect(await screen.findByText("Zuletzt gehört")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Lieblingssongs" })).toBeTruthy();
  });
});