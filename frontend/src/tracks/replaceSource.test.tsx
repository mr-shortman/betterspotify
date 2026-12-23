import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Track } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { ToastViewport, useToast } from "../ui/Toast";
import { TrackMenu } from "./TrackMenu";

function track(overrides: Partial<Track> = {}): Track {
  return {
    id: 1,
    youtube_id: "vid00000001",
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: "Song A",
    artist: { id: 3, name: "Artist A" },
    album: null,
    year: null,
    duration_s: 185,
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

function openMenu() {
  fireEvent.click(screen.getByRole("button", { name: "Track options" }));
  return screen.getByRole("menu");
}

function openReplaceDialog() {
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Replace source" }));
  return screen.getByRole("dialog");
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  useToast.setState({ messages: [] });
});

afterEach(() => {
  cleanup();
  useToast.setState({ messages: [] });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Replace source menu item", () => {
  it("is shown for a ready track and disabled while downloading or processing", () => {
    renderWithProviders(<TrackMenu track={track({ status: "ready" })} />);
    openMenu();
    const item = screen.getByRole("menuitem", { name: "Replace source" }) as HTMLButtonElement;
    expect(item.disabled).toBe(false);
    expect(screen.getByRole("menuitem", { name: "Edit details" })).toBeTruthy();

    cleanup();
    renderWithProviders(<TrackMenu track={track({ status: "downloading" })} />);
    openMenu();
    expect((screen.getByRole("menuitem", { name: "Replace source" }) as HTMLButtonElement).disabled).toBe(true);

    cleanup();
    renderWithProviders(<TrackMenu track={track({ status: "processing" })} />);
    openMenu();
    expect((screen.getByRole("menuitem", { name: "Replace source" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("is available for non-admin users without delete rights", () => {
    renderWithProviders(<TrackMenu track={track({ can_delete: false, added_by: null })} />);
    openMenu();
    expect((screen.getByRole("menuitem", { name: "Replace source" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("ReplaceSourceDialog", () => {
  it("links the current video on YouTube", () => {
    renderWithProviders(<TrackMenu track={track()} />);
    openReplaceDialog();
    expect(screen.getByText("Current video:")).toBeTruthy();
    const link = screen.getByRole("link", { name: "https://www.youtube.com/watch?v=vid00000001" });
    expect(link.getAttribute("href")).toBe("https://www.youtube.com/watch?v=vid00000001");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noreferrer");
  });

  it("focuses the URL input and disables Replace while empty", () => {
    renderWithProviders(<TrackMenu track={track()} />);
    openReplaceDialog();
    const input = screen.getByLabelText("YouTube link");
    expect(document.activeElement).toBe(input);
    expect((screen.getByRole("button", { name: "Replace" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "https://youtu.be/dQw4w9WgXcQ" } });
    expect((screen.getByRole("button", { name: "Replace" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("posts the URL, closes the dialog and shows the toast", async () => {
    const bodies: unknown[] = [];
    mockFetch({
      "POST /api/tracks/1/source": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return track({ youtube_id: "dQw4w9WgXcQ", status: "pending" });
      },
    });
    renderWithProviders(
      <>
        <TrackMenu track={track()} />
        <ToastViewport />
      </>,
    );
    openReplaceDialog();
    fireEvent.change(screen.getByLabelText("YouTube link"), { target: { value: "https://youtu.be/dQw4w9WgXcQ" } });
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    await screen.findByText("Download of the new source started");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bodies).toEqual([{ url: "https://youtu.be/dQw4w9WgXcQ" }]);
  });

  it("shows source_in_use and keeps the dialog open", async () => {
    mockFetch({
      "POST /api/tracks/1/source": () =>
        new Response(JSON.stringify({ error: { code: "source_in_use", message: "in use", other_id: 2 } }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        }),
    });
    renderWithProviders(<TrackMenu track={track()} />);
    openReplaceDialog();
    fireEvent.change(screen.getByLabelText("YouTube link"), { target: { value: "https://youtu.be/dQw4w9WgXcQ" } });
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    await screen.findByText("Another track already uses this video.");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("shows same_source on 400", async () => {
    mockFetch({
      "POST /api/tracks/1/source": () =>
        new Response(JSON.stringify({ error: { code: "same_source", message: "same" } }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
    });
    renderWithProviders(<TrackMenu track={track()} />);
    openReplaceDialog();
    fireEvent.change(screen.getByLabelText("YouTube link"), { target: { value: "https://youtu.be/vid00000001" } });
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    await screen.findByText("The track already uses this video.");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("clears a stale error when reopened", async () => {
    mockFetch({
      "POST /api/tracks/1/source": () =>
        new Response(JSON.stringify({ error: { code: "track_busy", message: "busy" } }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        }),
    });
    renderWithProviders(<TrackMenu track={track()} />);
    openReplaceDialog();
    fireEvent.change(screen.getByLabelText("YouTube link"), { target: { value: "https://youtu.be/dQw4w9WgXcQ" } });
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    await screen.findByText("The track is being downloaded. Try again in a moment.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    openReplaceDialog();
    expect(screen.queryByText("The track is being downloaded. Try again in a moment.")).toBeNull();
  });

  it("shows German texts", () => {
    useLocale.setState({ locale: "de" });
    renderWithProviders(<TrackMenu track={track()} />);
    fireEvent.click(screen.getByRole("button", { name: "Titel-Optionen" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Quelle ersetzen" }));
    expect(screen.getByRole("dialog", { name: "Quelle ersetzen" })).toBeTruthy();
    expect(
      screen.getByText(
        "Füge einen YouTube-Link zum richtigen Video ein. Die Tonspur wird neu geladen; Titel, Likes und Playlists bleiben.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Aktuelles Video:")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Abbrechen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ersetzen" })).toBeTruthy();
  });
});
