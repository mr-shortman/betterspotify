import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Routes, useLocation } from "react-router";
import { useLocale } from "../i18n";
import type { Album, Artist, Playlist, SearchResult, Track } from "../lib/types";
import { resetPlayer, usePlayer } from "../player/store";
import { mockFetch, renderWithProviders } from "../test/render";
import { useRecentSearches } from "./recentSearches";
import { SearchField } from "./SearchField";
import { SearchPage } from "./SearchPage";
import { useSearchSource } from "./searchSource";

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

function artist(id: number, name: string): Artist {
  return { id, name, track_count: 1 };
}

function album(id: number): Album {
  return {
    id,
    title: `Album ${id}`,
    year: null,
    artist: { id: 1, name: "Artist" },
    track_count: 1,
    cover_youtube_id: null,
    favorite: false,
  };
}

function playlist(id: number): Playlist {
  return {
    id,
    name: `Playlist ${id}`,
    description: "",
    visibility: "private",
    owner: { id: 1, username: "ada" },
    track_count: 1,
    duration_s: 180,
    cover_youtube_ids: [],
    has_custom_cover: false,
    followed: false,
    is_owner: true,
    can_add: true,
    can_reorder: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
  };
}

function emptyResult(overrides: Partial<SearchResult> = {}): SearchResult {
  return { youtube: null, tracks: [], artists: [], albums: [], playlists: [], ...overrides };
}

function jsonResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const ytSong = {
  youtube_id: "ytm00000001",
  title: "From YouTube",
  artists: ["Someone"],
  artist_ids: [null],
  album: null,
  duration_s: 200,
  thumbnail_url: null,
  existing_track_id: null,
};

/** Stubs fetch and records the requested library searches; YouTube Music answers with one song. */
function stubSearchFetch(respond: (url: URL) => unknown): string[] {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("/api/ytmusic/")) return jsonResponse({ songs: [ytSong], albums: [], artists: [] });
    if (url === "/api/auth/me") return jsonResponse(null);
    urls.push(url);
    const result = respond(new URL(url, "http://localhost"));
    return result instanceof Response ? result : jsonResponse(result);
  });
  return urls;
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderSearch(initialEntry: string) {
  return renderWithProviders(
    <Routes>
      <Route
        path="/search"
        element={
          <>
            <SearchField />
            <SearchPage />
          </>
        }
      />
      <Route path="/import" element={<LocationProbe />} />
    </Routes>,
    { route: initialEntry },
  );
}

beforeEach(() => {
  useRecentSearches.getState().clear();
  useSearchSource.getState().setSource("ytmusic");
  useLocale.setState({ locale: "en" });
  resetPlayer();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("SearchPage", () => {
  it("debounces typing: one request for \"hal\" after 200 ms, not one per key", async () => {
    vi.useFakeTimers();
    const urls = stubSearchFetch(() => emptyResult({ tracks: [track(1)] }));
    renderSearch("/search");

    const input = screen.getByLabelText("Search");
    fireEvent.change(input, { target: { value: "h" } });
    fireEvent.change(input, { target: { value: "ha" } });
    fireEvent.change(input, { target: { value: "hal" } });
    expect(urls).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0]!, "http://localhost").searchParams.get("q")).toBe("hal");

    // Typing more within the debounce window resets the timer.
    fireEvent.change(input, { target: { value: "hall" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(199);
    });
    expect(urls).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(urls).toHaveLength(2);
    expect(new URL(urls[1]!, "http://localhost").searchParams.get("q")).toBe("hall");
  });

  it("does not send a request for an empty query", async () => {
    const urls = stubSearchFetch(() => emptyResult());
    renderSearch("/search");
    await act(async () => {
      await Promise.resolve();
    });
    expect(urls).toHaveLength(0);
  });

  it("clears results when the input is emptied", async () => {
    stubSearchFetch(() => emptyResult({ tracks: [track(1)] }));
    renderSearch("/search");

    const input = screen.getByLabelText("Search");
    fireEvent.change(input, { target: { value: "hal" } });
    await waitFor(() => expect(screen.queryByText("Song 1")).not.toBeNull());

    fireEvent.change(input, { target: { value: "" } });
    await waitFor(() => expect(screen.queryByText("Song 1")).toBeNull());
    expect(screen.queryByRole("region", { name: "In your library" })).toBeNull();
  });

  it("plays track results with context {type: \"search\", id: null}", async () => {
    stubSearchFetch(() => emptyResult({ tracks: [track(1), track(2)] }));
    renderSearch("/search?q=hal");

    await screen.findByText("Song 1");
    fireEvent.click(screen.getAllByLabelText("Play")[1]!);
    expect(usePlayer.getState().context).toEqual({ type: "search", id: null });
  });

  it("shows artists, albums and playlist sections", async () => {
    stubSearchFetch(() =>
      emptyResult({
        tracks: [track(1)],
        artists: [artist(1, "Hal Artist")],
        albums: [album(1)],
        playlists: [playlist(1)],
      }),
    );
    renderSearch("/search?q=hal");

    await screen.findByText("Song 1");
    expect(screen.getByText("Hal Artist")).toBeTruthy();
    expect(screen.getByText("Album 1")).toBeTruthy();
    expect(screen.getByText("Playlist 1")).toBeTruthy();
  });

  it("shows only what the filter asks for", async () => {
    stubSearchFetch(() => emptyResult({ tracks: [track(1)], albums: [album(1)], playlists: [playlist(1)] }));
    renderSearch("/search?q=hal");
    await screen.findByText("Song 1");
    await screen.findByText("From YouTube");

    fireEvent.click(screen.getByRole("button", { name: "Albums" }));
    expect(screen.getByText("Album 1")).toBeTruthy();
    expect(screen.queryByText("Song 1")).toBeNull();
    expect(screen.queryByText("Playlist 1")).toBeNull();
    expect(screen.queryByText("From YouTube")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Playlists" }));
    expect(screen.getByText("Playlist 1")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "On YouTube Music" })).toBeNull();
  });

  it("shows YouTube Music below the library, also when the library has nothing", async () => {
    stubSearchFetch(() => emptyResult());
    renderSearch("/search?q=zzz");
    await screen.findByText('Nothing in your library for "zzz"');
    const music = screen.getByRole("region", { name: "On YouTube Music" });
    expect(await within(music).findByText("From YouTube")).toBeTruthy();
  });

  it("switches between YouTube Music and YouTube and remembers it", async () => {
    const video = {
      youtube_id: "vidvidvid01",
      title: "Falco - Jeanny (Video)",
      channel: "FALCO",
      duration_s: 360,
      thumbnail_url: null,
      existing_track_id: null,
    };
    const imported: unknown[] = [];
    mockFetch({
      "GET /api/search": () => emptyResult(),
      "GET /api/ytmusic/search": () => ({ songs: [ytSong], albums: [], artists: [] }),
      "GET /api/youtube/search": () => [video, { ...video, youtube_id: "vidvidvid02", title: "Known", duration_s: 61, existing_track_id: 4 }],
      "POST /api/import": (init) => {
        imported.push(JSON.parse(String(init?.body)));
        return {};
      },
    });
    const { unmount } = renderSearch("/search?q=falco");
    await screen.findByText("From YouTube");
    fireEvent.click(screen.getByRole("button", { name: "YouTube" }));
    const results = await screen.findByRole("region", { name: "On YouTube" });
    await within(results).findByText("Falco - Jeanny (Video)");
    expect(within(results).getByText("6:00 · FALCO")).toBeTruthy();
    const link = within(results).getByRole("link", { name: "Open on YouTube: Falco - Jeanny (Video)" });
    expect(link.getAttribute("href")).toBe("https://www.youtube.com/watch?v=vidvidvid01");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(screen.queryByText("From YouTube")).toBeNull();
    expect(within(results).getByRole("img", { name: "In the library" })).toBeTruthy();
    fireEvent.click(within(results).getByRole("button", { name: "Download Falco - Jeanny (Video)" }));
    await waitFor(() => expect(imported).toHaveLength(1));
    expect(imported[0]).toMatchObject({ mode: "video", url: expect.stringContaining("vidvidvid01") as string });

    // Only YouTube Music knows albums.
    fireEvent.click(screen.getByRole("button", { name: "Albums" }));
    expect(screen.getByRole("region", { name: "On YouTube Music" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Search on" })).toBeNull();

    unmount();
    expect(localStorage.getItem("bs.search-source")).toBe("youtube");
  });

  it("searches on SoundCloud and imports from the link of the song", async () => {
    const song = {
      url: "https://soundcloud.com/dj/remix",
      title: "Jeanny (Remix)",
      channel: "DJ",
      duration_s: 61,
      thumbnail_url: null,
      existing_track_id: null,
    };
    const imported: unknown[] = [];
    mockFetch({
      "GET /api/search": () => emptyResult(),
      "GET /api/ytmusic/search": () => ({ songs: [ytSong], albums: [], artists: [] }),
      "GET /api/soundcloud/search": () => [song],
      "POST /api/import": (init) => {
        imported.push(JSON.parse(String(init?.body)));
        return {};
      },
    });
    renderSearch("/search?q=falco");
    fireEvent.click(await screen.findByRole("button", { name: "SoundCloud" }));
    const results = await screen.findByRole("region", { name: "On SoundCloud" });
    const link = await within(results).findByRole("link", { name: "Open on SoundCloud: Jeanny (Remix)" });
    expect(link.getAttribute("href")).toBe(song.url);
    fireEvent.click(within(results).getByRole("button", { name: "Download Jeanny (Remix)" }));
    await waitFor(() => expect(imported).toEqual([{ url: song.url, mode: "video" }]));
    expect(localStorage.getItem("bs.search-source")).toBe("soundcloud");
  });

  it("previews a SoundCloud link in the search field", async () => {
    const previewed: unknown[] = [];
    mockFetch({
      "POST /api/import/preview": (init) => {
        previewed.push(JSON.parse(String(init?.body)));
        return { kind: "needs_choice", video_id: "x", playlist_id: "y" };
      },
    });
    renderSearch(`/search?q=${encodeURIComponent("https://on.soundcloud.com/1tHgY")}`);
    await screen.findByText("Link detected");
    await waitFor(() => expect(previewed).toEqual([{ url: "https://on.soundcloud.com/1tHgY" }]));
  });

  it("previews a pasted link and adds it to the downloads", async () => {
    const imported: unknown[] = [];
    mockFetch({
      "POST /api/import/preview": () => ({
        kind: "video",
        video: {
          youtube_id: "dQw4w9WgXcQ",
          title: "Linked song",
          artist: "Someone",
          album: null,
          year: null,
          duration_s: 200,
          thumbnail_url: null,
          source_title: "x",
          source_channel: "y",
          existing_track_id: null,
        },
      }),
      "POST /api/import": (init) => {
        imported.push(JSON.parse(String(init?.body)));
        return {};
      },
    });
    renderSearch("/search?q=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ");
    await screen.findByText("Link detected");
    await screen.findByDisplayValue("Linked song");
    fireEvent.click(screen.getByRole("button", { name: "Add to library" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/import"));
    expect(imported).toEqual([{ url: "https://youtu.be/dQw4w9WgXcQ", mode: "video" }]);
  });

  it("offers the last searches while the field is empty", async () => {
    useRecentSearches.getState().add("losing my");
    useRecentSearches.getState().add("losing my religion");
    useRecentSearches.getState().add("enya");
    expect(useRecentSearches.getState().entries).toEqual(["enya", "losing my religion"]);
    stubSearchFetch(() => emptyResult({ tracks: [track(1)] }));
    renderSearch("/search");
    fireEvent.click(screen.getByRole("button", { name: "enya" }));
    await screen.findByText("Song 1");
    expect((screen.getByLabelText("Search") as HTMLInputElement).value).toBe("enya");
  });

  it("opens the search from another page while typing", async () => {
    stubSearchFetch(() => emptyResult({ tracks: [track(1)] }));
    renderWithProviders(
      <>
        <SearchField />
        <Routes>
          <Route path="/search" element={<SearchPage />} />
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </>,
      { route: "/library" },
    );
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "hal" } });
    await screen.findByText("Song 1");
  });
});
