import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Routes } from "react-router";
import { useLocale } from "../i18n";
import type { Album, HomeData, Me, Playlist, Track } from "../lib/types";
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

function album(id: number): Album {
  return {
    id,
    title: `Album ${id}`,
    year: 2020,
    artist: { id: 1, name: "Artist" },
    track_count: 9,
    cover_youtube_id: null,
    favorite: false,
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
    smart_shuffle_every: 3,
    ...overrides,
  };
}

function homeData(overrides: Partial<HomeData> = {}): HomeData {
  return {
    recent: [],
    recent_artists: [],
    recently_added: [],
    playlists: [],
    rediscover: [],
    similar: [],
    albums: [],
    unheard: [],
    radio_songs: [],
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

  it("renders the shortcuts and the rows, with the suggestions below", async () => {
    mockHome(
      homeData({
        recent: [{ type: "track", track: track(1) }],
        recently_added: [track(2), track(3)],
        playlists: [playlist(7)],
        rediscover: [track(4)],
        similar: [
          { seed: track(20), tracks: [track(5)] },
          { seed: track(21), tracks: [track(6)] },
        ],
        albums: [album(3)],
        unheard: [track(8)],
        radio_songs: [track(9)],
      }),
    );
    renderWithProviders(<HomePage />);
    for (const id of [2, 3, 4, 5, 6, 8, 9]) expect(await screen.findByText(`Song ${id}`)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Playlist 7" }).getAttribute("href")).toBe("/playlists/7");
    expect(screen.getByRole("link", { name: "Liked songs" }).getAttribute("href")).toBe("/library/liked");
    const headings = (level: number) => screen.getAllByRole("heading", { level }).map((heading) => heading.textContent);
    expect(headings(2)).toEqual(["Recently played", "Recently added", "For you"]);
    expect(headings(3)).toEqual([
      "Because you heard “Song 20”",
      "Albums for today",
      "Not heard yet",
      "Because you heard “Song 21”",
      "Start a radio",
      "Haven't heard in a while",
    ]);
  });

  it("shows where the music came from instead of single songs", async () => {
    mockHome(
      homeData({
        recent: [
          { type: "playlist", playlist: playlist(7) },
          { type: "album", album: album(3) },
          { type: "radio", radio: { seed_track_id: 5, seed: track(5) } },
          { type: "liked" },
          { type: "track", track: track(1) },
        ],
        recent_artists: [
          { id: 4, name: "Nina", cover_id: "abc" },
          { id: 5, name: "Otis", cover_id: null },
        ],
      }),
    );
    renderWithProviders(<HomePage />);
    const row = (await screen.findByRole("heading", { name: "Recently played" })).closest("section")!;
    expect(within(row).getByRole("link", { name: "Playlist 7" }).getAttribute("href")).toBe("/playlists/7");
    expect(within(row).getByRole("link", { name: "Album 3" }).getAttribute("href")).toBe("/albums/3");
    expect(within(row).getByRole("link", { name: "Song 5" }).getAttribute("href")).toBe("/radio/5");
    expect(within(row).getByRole("link", { name: "Liked songs" }).getAttribute("href")).toBe("/library/liked");
    const pills = screen.getByRole("navigation", { name: "Recently heard artists" });
    expect(within(pills).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/artists/4", "/artists/5"]);

    fireEvent.click(within(row).getByRole("button", { name: "Song 1" }));
    expect(usePlayer.getState().queue.map(({ id }) => id)).toEqual([1]);
  });

  it("begins a radio, but not in a party", async () => {
    mockFetch({
      "GET /api/home": () => homeData({ recently_added: [track(2)], radio_songs: [track(9)] }),
      "GET /api/auth/me": () => me(),
      "POST /api/radio": () => ({ seed_track_id: 9, title: "Song 9", entries: [], seed: track(9) }),
    });
    renderWithProviders(<HomePage />);
    fireEvent.click(await screen.findByRole("button", { name: "Song 9" }));
    expect(usePlayer.getState().context).toEqual({ type: "radio", id: 9 });
    act(() => usePlayer.setState({ role: "party" }));
    expect(screen.queryByRole("button", { name: "Song 9" })).toBeNull();
  });

  it("hides rows without items when other rows have content", async () => {
    mockHome(homeData({ recently_added: [track(2)] }));
    renderWithProviders(<HomePage />);
    expect(await screen.findByText("Song 2")).toBeTruthy();
    expect(screen.getByText("Recently added")).toBeTruthy();
    expect(screen.queryByText("Recently played")).toBeNull();
    expect(screen.queryByText("Your playlists")).toBeNull();
    expect(screen.queryByText("For you")).toBeNull();
    expect(screen.queryByText("Nothing here yet")).toBeNull();
  });

  it("hides rows without items and shows a welcome card when everything is empty", async () => {
    mockHome(homeData());
    renderWithProviders(<HomePage />);
    expect(await screen.findByText("Nothing here yet")).toBeTruthy();
    expect(screen.queryByText("Recently played")).toBeNull();
    expect(screen.queryByText("Recently added")).toBeNull();
    expect(screen.queryByText("Your playlists")).toBeNull();
    expect(screen.queryByText("For you")).toBeNull();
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
        recent: [{ type: "track", track: track(1) }],
        playlists: [playlist(7)],
      }),
    );
    renderWithProviders(<HomePage />);
    expect(await screen.findByText("Guten Morgen")).toBeTruthy();
    expect(await screen.findByText("Zuletzt gehört")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Lieblingssongs" })).toBeTruthy();
  });
});