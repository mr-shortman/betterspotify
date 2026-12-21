import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Routes, useLocation } from "react-router";
import { useLocale } from "../i18n";
import type { Album, Artist, Playlist, SearchResult, Track } from "../lib/types";
import { resetPlayer, usePlayer } from "../player/store";
import { renderWithProviders } from "../test/render";
import { SearchPage } from "./SearchPage";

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

/** Stubs fetch and records the requested URLs; returns the list. */
function stubSearchFetch(respond: (url: URL) => unknown): string[] {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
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
      <Route path="/search" element={<SearchPage />} />
      <Route path="/import" element={<LocationProbe />} />
    </Routes>,
    { route: initialEntry },
  );
}

beforeEach(() => {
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
    expect(screen.queryByText("Tracks")).toBeNull();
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

  it("hides sections without results", async () => {
    stubSearchFetch(() => emptyResult({ tracks: [track(1)] }));
    renderSearch("/search?q=hal");

    await screen.findByText("Song 1");
    expect(screen.queryByText("Artists")).toBeNull();
    expect(screen.queryByText("Albums")).toBeNull();
    expect(screen.queryByText("Playlists")).toBeNull();
    expect(screen.queryByText(/No results/)).toBeNull();
  });

  it("shows a YouTube import card for a link query and navigates on Import", async () => {
    stubSearchFetch(() =>
      emptyResult({ youtube: { kind: "video", video_id: "dQw4w9WgXcQ", playlist_id: null } }),
    );
    renderSearch("/search?q=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ");

    await screen.findByText("YouTube link detected");
    expect(screen.getByText("Video")).toBeTruthy();
    fireEvent.click(screen.getByText("Import"));
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        "/import?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ",
      );
    });
  });

  it("shows the no-results text with the query", async () => {
    stubSearchFetch(() => emptyResult());
    renderSearch("/search?q=zzz");

    await screen.findByText('No results for "zzz"');
  });
});