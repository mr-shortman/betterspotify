import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Track } from "../lib/types";
import { renderWithProviders } from "../test/render";
import { TracksTab } from "./TracksTab";
import { resetPlayer, usePlayer } from "../player/store";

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

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  callback: IntersectionObserverCallback;
  elements: Element[] = [];

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    FakeIntersectionObserver.instances.push(this);
  }

  observe(element: Element) {
    this.elements.push(element);
  }

  unobserve() {}

  disconnect() {}

  trigger() {
    const target = this.elements[0] ?? document.body;
    this.callback(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
}

function jsonResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function stubTracksFetch(
  respond: (url: URL) => unknown,
): string[] {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    const result = respond(new URL(url, "http://localhost"));
    return result instanceof Response ? result : jsonResponse(result);
  });
  return urls;
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  FakeIntersectionObserver.instances = [];
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TracksTab", () => {
  it("requests tracks sorted by date added and applies the added-by-me filter", async () => {
    const urls = stubTracksFetch(() => ({ items: [track(1)], next_cursor: null }));
    renderWithProviders(<TracksTab />, { route: "/library" });
    await screen.findByText("Song 1");
    expect(urls[0]).toBe("/api/tracks?sort=added_at&order=desc&limit=50");

    fireEvent.click(screen.getByRole("button", { name: "Added by me" }));
    await waitFor(() => expect(urls.length).toBe(2));
    const params = new URL(urls[1]!, "http://localhost").searchParams;
    expect(params.get("added_by")).toBe("me");
    expect(params.get("sort")).toBe("added_at");
  });

  it("requests title sort ascending when the sort changes to Title", async () => {
    const urls = stubTracksFetch(() => ({ items: [track(1)], next_cursor: null }));
    renderWithProviders(<TracksTab />, { route: "/library" });
    await screen.findByText("Song 1");
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "title" } });
    await waitFor(() => expect(urls.length).toBe(2));
    expect(urls[1]).toBe("/api/tracks?sort=title&order=asc&limit=50");
  });

  it("loads the next page with the cursor when the sentinel intersects", async () => {
    const urls = stubTracksFetch((url) =>
      url.searchParams.get("cursor")
        ? { items: [track(2)], next_cursor: null }
        : { items: [track(1)], next_cursor: "next-page" },
    );
    renderWithProviders(<TracksTab />, { route: "/library" });
    await screen.findByText("Song 1");
    await waitFor(() => expect(FakeIntersectionObserver.instances.length).toBeGreaterThan(0));
    act(() => {
      FakeIntersectionObserver.instances.at(-1)!.trigger();
    });
    await screen.findByText("Song 2");
    expect(urls).toHaveLength(2);
    const params = new URL(urls[1]!, "http://localhost").searchParams;
    expect(params.get("cursor")).toBe("next-page");
  });

  it("starts playback of the loaded list on double-click", async () => {
    resetPlayer();
    stubTracksFetch(() => ({ items: [track(1), track(2)], next_cursor: null }));
    renderWithProviders(<TracksTab />, { route: "/library" });
    await screen.findByText("Song 1");
    fireEvent.doubleClick(screen.getByText("Song 2").closest("tr")!);
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([1, 2]);
    expect(state.index).toBe(1);
    expect(state.isPlaying).toBe(true);
    expect(state.context).toEqual({ type: "tracks", id: null });
  });

  it("shows the error without the empty state when the request fails", async () => {
    stubTracksFetch(
      () =>
        new Response(JSON.stringify({ error: { code: "unknown_error", message: "boom" } }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        }),
    );
    renderWithProviders(<TracksTab />, { route: "/library" });
    await screen.findByText("Something went wrong.");
    expect(screen.queryByText("No tracks yet.")).toBeNull();
  });

  it("shows an empty state linking to the search", async () => {
    stubTracksFetch(() => ({ items: [], next_cursor: null }));
    renderWithProviders(<TracksTab />, { route: "/library" });
    const link = await screen.findByRole("link", { name: "Find music" });
    expect(link.getAttribute("href")).toBe("/search");
  });
});
