import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type {
  JobDetail,
  SpotifyCandidate,
  SpotifyImportDetail,
  SpotifyImportTrack,
} from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { SpotifyReviewPage } from "./SpotifyReviewPage";

function candidate(
  youtubeId: string,
  score: number,
  overrides: Partial<SpotifyCandidate> = {},
): SpotifyCandidate {
  return {
    youtube_id: youtubeId,
    title: `Video ${youtubeId}`,
    channel: "Channel A",
    duration_s: 180,
    thumbnail_url: null,
    source: "search",
    score,
    breakdown: { title: 45, artist: 25, duration: 20, channel: 10, penalty: 0 },
    penalty_words: [],
    existing_track_id: null,
    ...overrides,
  };
}

function track(id: number, overrides: Partial<SpotifyImportTrack> = {}): SpotifyImportTrack {
  return {
    id,
    position: id - 1,
    spotify_track_id: `sp${id}`,
    title: `Song ${id}`,
    artists: ["Artist A"],
    album: "Album A",
    year: 2020,
    duration_ms: 180000,
    added_at: null,
    search_status: "done",
    error_code: null,
    query: null,
    candidates: [],
    selected_youtube_id: null,
    ...overrides,
  };
}

function detail(overrides: Partial<SpotifyImportDetail> = {}): SpotifyImportDetail {
  return {
    id: 7,
    source: "link",
    url: "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe",
    name: "Road trip",
    spotify_playlist_id: "37i9dQZF1DX4UtSsGT1Sbe",
    cover_url: null,
    status: "review",
    total: 3,
    searched: 3,
    truncated: false,
    job_id: null,
    playlist_id: null,
    created_at: "2026-01-01T00:00:00Z",
    tracks: [
      track(1, {
        candidates: [candidate("yt1", 92)],
        selected_youtube_id: "yt1",
      }),
      track(2, {
        candidates: [candidate("yt2", 65)],
        selected_youtube_id: "yt2",
      }),
      track(3),
    ],
    ...overrides,
  };
}

function jobDetail(playlistId: number | null): JobDetail {
  return {
    id: 10,
    url: "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe",
    type: "playlist",
    title: "Road trip",
    status: "queued",
    total: 2,
    done: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    unresolved: 0,
    archived_at: null,
    private: false,
    playlist_id: playlistId,
    created_at: "2026-01-01T10:00:00Z",
    finished_at: null,
    user: { id: 1, username: "ada" },
    items: [],
  };
}

function errorResponse(status: number, code: string, message: string) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderPage() {
  return renderWithProviders(<SpotifyReviewPage />, {
    route: "/import/spotify/7",
    path: "/import/spotify/:id",
  });
}

function renderPageWithProbe() {
  return renderWithProviders(
    <Routes>
      <Route path="/import/spotify/:id" element={<SpotifyReviewPage />} />
      <Route path="/import" element={<LocationProbe />} />
      <Route path="/playlists/:id" element={<LocationProbe />} />
    </Routes>,
    { route: "/import/spotify/7" },
  );
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SpotifyReviewPage", () => {
  it("shows search progress with pending rows and a disabled import button", async () => {
    mockFetch({
      "GET /api/spotify-imports/7": () =>
        detail({
          status: "searching",
          searched: 1,
          total: 3,
          tracks: [
            track(1, { search_status: "pending" }),
            track(2, { search_status: "pending" }),
            track(3, { search_status: "pending" }),
          ],
        }),
    });
    renderPage();
    await screen.findByText("Searching on YouTube Music… 1 of 3");
    expect(screen.getAllByText("Searching…")).toHaveLength(3);
    const button = screen.getByRole("button", {
      name: "Import 0 tracks",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("shows score badges, summary, selected matches and the import count", async () => {
    mockFetch({
      "GET /api/spotify-imports/7": () => detail(),
    });
    renderPage();
    await screen.findByText("1 good · 1 to check · 1 without match");
    expect(screen.getByText("Good")).toBeTruthy();
    expect(screen.getByText("Check")).toBeTruthy();
    expect(screen.getByText("No match selected")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import 2 tracks" })).toBeTruthy();

    const expand = screen.getAllByRole("button", { name: /Show matches/ })[0]!;
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(expand);
    expect(expand.getAttribute("aria-expanded")).toBe("true");
  });

  it("counts tracks that are not searched yet as to check, not as without match", async () => {
    const pending = Array.from({ length: 4 }, (_, index) => track(index + 3, { search_status: "pending" }));
    mockFetch({
      "GET /api/spotify-imports/7": () =>
        detail({
          status: "searching",
          tracks: [
            track(1, { candidates: [candidate("yt1", 92)], selected_youtube_id: "yt1" }),
            track(2),
            ...pending,
          ],
        }),
    });
    renderPage();
    await screen.findByText("1 good · 4 to check · 1 without match");
  });

  it("shows a long import in steps while scrolling", async () => {
    const reached: (() => void)[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: IntersectionObserverCallback) {
          reached.push(() =>
            callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver),
          );
        }
        observe() {}
        disconnect() {}
      },
    );
    mockFetch({
      "GET /api/spotify-imports/7": () =>
        detail({ source: "csv", tracks: Array.from({ length: 150 }, (_, index) => track(index + 1)) }),
    });
    renderPage();
    await screen.findByText("Song 100");
    expect(screen.queryByText("Song 101")).toBeNull();
    act(() => reached.at(-1)!());
    expect(screen.getByText("Song 150")).toBeTruthy();
  });

  it("filters to tracks that need attention", async () => {
    mockFetch({
      "GET /api/spotify-imports/7": () => detail(),
    });
    renderPage();
    await screen.findByText("Song 1");
    fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
    expect(screen.queryByText("Song 1")).toBeNull();
    expect(screen.getByText("Song 2")).toBeTruthy();
    expect(screen.getByText("Song 3")).toBeTruthy();
  });

  it("shows the translated error of a failed track", async () => {
    mockFetch({
      "GET /api/spotify-imports/7": () =>
        detail({
          status: "searching",
          tracks: [
            track(1, { search_status: "failed", error_code: "bot_detected" }),
          ],
        }),
    });
    renderPage();
    await screen.findByText(
      "YouTube blocked the download (bot check). An admin can upload a cookies.txt.",
    );
  });

  it("confirms the import and navigates to the new playlist", async () => {
    const confirmCalls: string[] = [];
    mockFetch({
      "GET /api/spotify-imports/7": () => detail(),
      "POST /api/spotify-imports/7/confirm": (init) => {
        confirmCalls.push(init?.method ?? "GET");
        return jobDetail(42);
      },
    });
    renderPageWithProbe();
    await screen.findByText("1 good · 1 to check · 1 without match");
    fireEvent.click(screen.getByRole("button", { name: "Import 2 tracks" }));
    await waitFor(() => expect(confirmCalls).toEqual(["POST"]));
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/playlists/42"),
    );
  });

  it("shows the translated confirm error when the import is not ready", async () => {
    mockFetch({
      "GET /api/spotify-imports/7": () => detail(),
      "POST /api/spotify-imports/7/confirm": () =>
        errorResponse(409, "spotify_import_not_ready", "still searching"),
    });
    renderPage();
    await screen.findByText("1 good · 1 to check · 1 without match");
    fireEvent.click(screen.getByRole("button", { name: "Import 2 tracks" }));
    expect(await screen.findByText("The search is still running.")).toBeTruthy();
  });

  it("shows an imported import with its playlist and without the import button", async () => {
    mockFetch({
      "GET /api/spotify-imports/7": () =>
        detail({ status: "imported", playlist_id: 42 }),
    });
    renderPage();
    await screen.findByText("Imported");
    const link = screen.getByRole("link", { name: "Open playlist" });
    expect(link.getAttribute("href")).toBe("/playlists/42");
    expect(screen.queryByRole("button", { name: "Import 2 tracks" })).toBeNull();
  });

  it("deletes the import after confirmation and navigates to /import", async () => {
    let deleteCalls = 0;
    mockFetch({
      "GET /api/spotify-imports/7": () => detail(),
      "DELETE /api/spotify-imports/7": () => {
        deleteCalls += 1;
        return new Response(null, { status: 204 });
      },
    });
    renderPageWithProbe();
    await screen.findByText("1 good · 1 to check · 1 without match");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this Spotify import?" });
    expect(
      within(dialog).getByText("Playlists and tracks that were already imported stay."),
    ).toBeTruthy();
    expect(deleteCalls).toBe(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteCalls).toBe(1));
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/import"),
    );
  });

  it("shows German texts in the German locale", async () => {
    useLocale.setState({ locale: "de" });
    mockFetch({
      "GET /api/spotify-imports/7": () => detail(),
    });
    renderPage();
    await screen.findByText("Bereit zur Prüfung");
    expect(screen.getByText("Spotify-Link")).toBeTruthy();
    expect(screen.getByText("1 gut · 1 zu prüfen · 1 ohne Treffer")).toBeTruthy();
    expect(screen.getByText("Gut")).toBeTruthy();
    expect(screen.getByText("Prüfen")).toBeTruthy();
    expect(screen.getByText("Kein Treffer ausgewählt")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Alle" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Braucht Aufmerksamkeit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "2 Titel importieren" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Löschen" })).toBeTruthy();
  });
});
