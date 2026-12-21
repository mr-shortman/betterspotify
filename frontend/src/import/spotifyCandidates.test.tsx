import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type {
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

function threeCandidates(): SpotifyImportTrack {
  return track(1, {
    candidates: [
      candidate("yt1", 92, {
        title: "Best match",
        channel: "Channel One",
        existing_track_id: 11,
      }),
      candidate("yt2", 65, {
        title: "Live version",
        channel: "Channel Two",
        breakdown: { title: 41, artist: 25, duration: 20, channel: 10, penalty: 25 },
        penalty_words: ["live"],
      }),
      candidate("yt3", 30, {
        title: "Bad match",
        channel: "Channel Three",
      }),
    ],
    selected_youtube_id: "yt1",
  });
}

function errorResponse(status: number, code: string, message: string) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderPage() {
  return renderWithProviders(<SpotifyReviewPage />, {
    route: "/import/spotify/7",
    path: "/import/spotify/:id",
  });
}

async function expandSong(name = "Song 1") {
  await screen.findByText(name);
  fireEvent.click(
    screen.getByRole("button", { name: new RegExp(`^(Show matches|Treffer zeigen): ${name}$`) }),
  );
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SpotifyCandidatePanel", () => {
  it("shows all candidates with scores, breakdowns and the don't-import option", async () => {
    mockFetch({
      "GET /api/spotify-imports/7": () =>
        detail({
          tracks: [threeCandidates(), track(2), track(3)],
        }),
    });
    renderPage();
    await expandSong();

    const group = screen.getByRole("radiogroup", { name: "Song 1" });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(4);
    expect(within(group).getByText("Best match")).toBeTruthy();
    expect(within(group).getByText("Live version")).toBeTruthy();
    expect(within(group).getByText("Bad match")).toBeTruthy();
    expect(within(group).getByText("In library")).toBeTruthy();
    expect(
      within(group).getByText(
        "Title 41/45 · Artist 25/25 · Duration 20/20 · Channel 10/10 · −25 (live)",
      ),
    ).toBeTruthy();
    expect(within(group).getByText("Don't import this track")).toBeTruthy();

    const links = within(group).getAllByRole("link", { name: "Open on YouTube" });
    expect(links[0]!.getAttribute("href")).toBe("https://www.youtube.com/watch?v=yt1");
    expect(links[0]!.getAttribute("target")).toBe("_blank");
    expect(links[0]!.getAttribute("rel")).toBe("noreferrer");
  });

  it("patches the chosen candidate and updates the row summary", async () => {
    const bodies: unknown[] = [];
    const updated = track(1, {
      candidates: [candidate("yt1", 92), candidate("yt2", 65)],
      selected_youtube_id: "yt2",
    });
    mockFetch({
      "GET /api/spotify-imports/7": () =>
        detail({
          tracks: [
            track(1, {
              candidates: [candidate("yt1", 92), candidate("yt2", 65)],
              selected_youtube_id: "yt1",
            }),
            track(2),
            track(3),
          ],
        }),
      "PATCH /api/spotify-imports/7/tracks/1": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return updated;
      },
    });
    renderPage();
    await expandSong();
    const group = screen.getByRole("radiogroup", { name: "Song 1" });
    fireEvent.click(within(group).getByRole("radio", { name: /Video yt2/ }));
    await waitFor(() =>
      expect(bodies).toEqual([{ selected_youtube_id: "yt2" }]),
    );
    await screen.findByText("0 good · 1 to check · 2 without match");
  });

  it("sends null when don't import is chosen", async () => {
    const bodies: unknown[] = [];
    const updated = track(1, {
      candidates: [candidate("yt1", 92)],
      selected_youtube_id: null,
    });
    mockFetch({
      "GET /api/spotify-imports/7": () => detail(),
      "PATCH /api/spotify-imports/7/tracks/1": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return updated;
      },
    });
    renderPage();
    await expandSong();
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Song 1" })).getByRole("radio", {
        name: "Don't import this track",
      }),
    );
    await waitFor(() =>
      expect(bodies).toEqual([{ selected_youtube_id: null }]),
    );
    await screen.findByText("0 good · 1 to check · 2 without match");
  });

  it("searches again with the edited query or an empty body", async () => {
    const bodies: unknown[] = [];
    let current = track(1, {
      query: "old query",
      candidates: [candidate("yt1", 92)],
      selected_youtube_id: "yt1",
    });
    mockFetch({
      "GET /api/spotify-imports/7": () =>
        detail({
          tracks: [current, track(2), track(3)],
        }),
      "POST /api/spotify-imports/7/tracks/1/search": (init) => {
        const body = JSON.parse(String(init?.body)) as { query?: string };
        bodies.push(body);
        current = { ...current, query: body.query ?? null };
        return current;
      },
    });
    renderPage();
    await expandSong();

    const input = screen.getByLabelText("Search query") as HTMLInputElement;
    expect(input.value).toBe("old query");
    fireEvent.change(input, { target: { value: "duran duran wolf" } });
    fireEvent.click(screen.getByRole("button", { name: "Search again" }));
    await waitFor(() => expect(bodies).toEqual([{ query: "duran duran wolf" }]));

    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Search again" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Search again" }));
    await waitFor(() => expect(bodies).toEqual([{ query: "duran duran wolf" }, {}]));
  });

  it("links a pasted YouTube video and clears the input", async () => {
    const bodies: unknown[] = [];
    const linked = track(1, {
      candidates: [
        candidate("yt1", 92),
        candidate("dQw4w9WgXcQ", 77, { source: "link", title: "Pasted video" }),
      ],
      selected_youtube_id: "dQw4w9WgXcQ",
    });
    mockFetch({
      "GET /api/spotify-imports/7": () => detail(),
      "POST /api/spotify-imports/7/tracks/1/link": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return linked;
      },
    });
    renderPage();
    await expandSong();
    const input = screen.getByLabelText("Paste a YouTube link") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "https://youtu.be/dQw4w9WgXcQ" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this video" }));
    await waitFor(() =>
      expect(bodies).toEqual([{ url: "https://youtu.be/dQw4w9WgXcQ" }]),
    );
    await waitFor(() => expect(input.value).toBe(""));
    expect(await screen.findByText("Your link")).toBeTruthy();
  });

  it("shows the translated error below a failed link action", async () => {
    mockFetch({
      "GET /api/spotify-imports/7": () => detail(),
      "POST /api/spotify-imports/7/tracks/1/link": () =>
        errorResponse(422, "video_unavailable", "Video unavailable"),
    });
    renderPage();
    await expandSong();
    fireEvent.change(screen.getByLabelText("Paste a YouTube link"), {
      target: { value: "https://youtu.be/dQw4w9WgXcQ" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Use this video" }));
    expect(
      await screen.findByText("The video is unavailable or was removed."),
    ).toBeTruthy();
  });

  it("disables every control for an imported import", async () => {
    mockFetch({
      "GET /api/spotify-imports/7": () =>
        detail({
          status: "imported",
          playlist_id: 42,
          tracks: [threeCandidates(), track(2), track(3)],
        }),
    });
    renderPage();
    await expandSong();

    const group = screen.getByRole("radiogroup", { name: "Song 1" });
    for (const radio of within(group).getAllByRole("radio")) {
      expect((radio as HTMLInputElement).disabled).toBe(true);
    }
    const searchButton = screen.getByRole("button", {
      name: "Search again",
    }) as HTMLButtonElement;
    const linkButton = screen.getByRole("button", {
      name: "Use this video",
    }) as HTMLButtonElement;
    expect(searchButton.disabled).toBe(true);
    expect(linkButton.disabled).toBe(true);
    expect((screen.getByLabelText("Search query") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("Paste a YouTube link") as HTMLInputElement).disabled).toBe(
      true,
    );
  });

  it("shows searching while pending without candidates but keeps actions usable", async () => {
    mockFetch({
      "GET /api/spotify-imports/7": () =>
        detail({
          status: "searching",
          tracks: [track(1, { search_status: "pending" }), track(2), track(3)],
        }),
    });
    renderPage();
    await expandSong();

    expect(screen.queryByRole("radiogroup", { name: "Song 1" })).toBeNull();
    expect(screen.getAllByText("Searching…")).toHaveLength(2);
    expect(
      (screen.getByRole("button", { name: "Search again" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Use this video" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("shows German texts in the German locale", async () => {
    useLocale.setState({ locale: "de" });
    mockFetch({
      "GET /api/spotify-imports/7": () =>
        detail({
          tracks: [threeCandidates(), track(2), track(3)],
        }),
    });
    renderPage();
    await expandSong();

    const group = screen.getByRole("radiogroup", { name: "Song 1" });
    expect(within(group).getByText("Diesen Titel nicht importieren")).toBeTruthy();
    expect(within(group).getByText(/Titel 41\/45/)).toBeTruthy();
    expect(within(group).getByText("In der Bibliothek")).toBeTruthy();
    expect(within(group).getAllByRole("link", { name: "Auf YouTube öffnen" })).toHaveLength(3);
    expect(screen.getByLabelText("Suchbegriff")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Erneut suchen" })).toBeTruthy();
    expect(screen.getByLabelText("YouTube-Link einfügen")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dieses Video verwenden" })).toBeTruthy();
  });
});
