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
    title: `Song ${id}`,
    artist: { id: 1, name: "Artist" },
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
    normalize_volume: true,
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
    expect(await screen.findByText("Good morning, ada")).toBeTruthy();
  });

  it("renders the four rows with their tracks and playlists", async () => {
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
    expect(screen.getByText("Your playlists")).toBeTruthy();
    expect(screen.getByText("Haven't heard in a while")).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
      "Recently played",
      "Recently added",
      "Your playlists",
      "Haven't heard in a while",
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
    expect(screen.queryByText("Welcome to BetterSpotify")).toBeNull();
  });

  it("hides rows without items and shows a welcome card when everything is empty", async () => {
    mockHome(homeData());
    renderWithProviders(<HomePage />);
    expect(await screen.findByText("Welcome to BetterSpotify")).toBeTruthy();
    expect(screen.queryByText("Recently played")).toBeNull();
    expect(screen.queryByText("Recently added")).toBeNull();
    expect(screen.queryByText("Your playlists")).toBeNull();
    expect(screen.queryByText("Haven't heard in a while")).toBeNull();
  });

  it("navigates to /import from the welcome card", async () => {
    mockHome(homeData());
    renderWithProviders(
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/import" element={<div>Import marker</div>} />
      </Routes>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Import music" }));
    expect(await screen.findByText("Import marker")).toBeTruthy();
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
    expect(await screen.findByText("Guten Morgen, ada")).toBeTruthy();
    expect(screen.getByText("Zuletzt gehört")).toBeTruthy();
    expect(screen.getByText("Deine Playlists")).toBeTruthy();
  });
});