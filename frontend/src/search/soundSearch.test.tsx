import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Routes, useLocation } from "react-router";
import { useLocale } from "../i18n";
import type { SimilarTracks, SoundSearchResult, Track } from "../lib/types";
import { resetPlayer, usePlayer } from "../player/store";
import { renderWithProviders } from "../test/render";
import { SimilarPage } from "../tracks/SimilarPage";
import { useRecentSearches } from "./recentSearches";
import { SearchField, searchPath } from "./SearchField";
import { SearchPage } from "./SearchPage";

function track(id: number): Track {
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
  };
}

/** Stubs fetch and records what the server was asked. */
function stubFetch(answers: Record<string, unknown>, role = "user"): string[] {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.startsWith("/api/auth/")) urls.push(url);
    const path = url.split("?")[0]!;
    const value = path === "/api/auth/me" ? { id: 1, username: "ada", role } : answers[path];
    return new Response(JSON.stringify(value ?? { error: { code: "not_found", message: "" } }), {
      status: value === undefined ? 404 : 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  return urls;
}

const found = (status: SoundSearchResult["status"], tracks: Track[] = []) => ({
  "/api/search/sound": { status, tracks } satisfies SoundSearchResult,
});

function Address() {
  const { pathname, search } = useLocation();
  return <div data-testid="address">{pathname + search}</div>;
}

function renderSearch(route: string) {
  return renderWithProviders(
    <Routes>
      <Route
        path="*"
        element={
          <>
            <SearchField />
            <SearchPage />
            <Address />
          </>
        }
      />
    </Routes>,
    { route },
  );
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  useRecentSearches.getState().clear();
  resetPlayer();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("search by sound", () => {
  it("keeps text and mode in the address", () => {
    expect(searchPath("")).toBe("/search");
    expect(searchPath("abba")).toBe("/search?q=abba");
    expect(searchPath("sad piano", true)).toBe("/search?q=sad+piano&by=sound");
    expect(searchPath("", true)).toBe("/search?by=sound");
  });

  it("switches with the text and back", async () => {
    const urls = stubFetch({ ...found("ready", [track(1)]), "/api/search": { youtube: null, tracks: [], artists: [], albums: [], playlists: [] } });
    renderSearch("/search?q=sad%20piano");
    expect(screen.getByRole("button", { name: "By name" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "By sound" }));
    expect(await screen.findByText("Song 1")).toBeTruthy();
    expect(screen.getByTestId("address").textContent).toBe("/search?q=sad+piano&by=sound");
    expect(urls).toContain("/api/search/sound?limit=50&q=sad%20piano");
    // A description is nothing for YouTube.
    expect(screen.queryByText("On YouTube Music")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "By name" }));
    expect(screen.getByTestId("address").textContent).toBe("/search?q=sad+piano");
  });

  it("asks only when the sentence is finished, and stays in the mode while typing", async () => {
    vi.useFakeTimers();
    const urls = stubFetch(found("ready", [track(1)]));
    renderSearch("/search?by=sound");
    const input = screen.getByRole("textbox", { name: "Search" });
    expect(input.getAttribute("placeholder")).toContain("Driving alone");
    for (const text of ["calm", "calm gui", "calm guitar"]) {
      fireEvent.change(input, { target: { value: text } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
    }
    expect(screen.getByTestId("address").textContent).toBe("/search?q=calm+guitar&by=sound");
    expect(urls).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(urls).toEqual(["/api/search/sound?limit=50&q=calm%20guitar"]);
  });

  it("offers examples without a text", async () => {
    stubFetch(found("ready", [track(1)]));
    renderSearch("/search?by=sound");
    fireEvent.click(screen.getByRole("button", { name: "Fast techno for a party" }));
    expect(await screen.findByText("Song 1")).toBeTruthy();
    expect(useRecentSearches.getState().entries).toEqual([]);
  });

  it("plays the results in their order", async () => {
    stubFetch(found("ready", [track(1), track(2)]));
    renderSearch("/search?q=sad&by=sound");
    await screen.findByText("Song 2");
    fireEvent.click(screen.getAllByRole("button", { name: /^Play/ })[1]!);
    expect(usePlayer.getState().queue.map((entry) => entry.id)).toEqual([1, 2]);
    expect(usePlayer.getState().index).toBe(1);
  });

  it.each([
    ["not_analyzed", "user", /An admin can add an analyzer/],
    ["not_analyzed", "admin", /Add an analyzer in the admin area/],
    ["not_ready", "user", /being analyzed/],
    ["off", "user", /switched off/],
    ["ready", "user", /no songs in your library/],
  ] as const)("explains an empty list: %s for %s", async (status, role, text) => {
    stubFetch(found(status), role);
    renderSearch("/search?q=sad&by=sound");
    expect(await screen.findByText(text)).toBeTruthy();
  });
});

describe("SimilarPage", () => {
  function renderSimilar(similar: SimilarTracks) {
    stubFetch({ "/api/tracks/7": track(7), "/api/tracks/7/similar": similar });
    renderWithProviders(<SimilarPage />, { route: "/tracks/7/similar", path: "/tracks/:id/similar" });
  }

  it("lists and plays the songs", async () => {
    renderSimilar({ analyzed: true, items: [track(1), track(2)] });
    expect(await screen.findByRole("heading", { name: "Song 7" })).toBeTruthy();
    expect(await screen.findByText("Song 2")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Play" })[0]!);
    expect(usePlayer.getState().queue.map((entry) => entry.id)).toEqual([1, 2]);
  });

  it("says that the song is not analyzed yet", async () => {
    renderSimilar({ analyzed: false, items: [] });
    expect(await screen.findByText(/has not been analyzed yet/)).toBeTruthy();
  });
});
