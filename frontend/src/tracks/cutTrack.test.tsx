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

const CUT = { source_id: "vid00000001", start_ms: 1500, end_ms: 60_000 };

function openCutDialog() {
  fireEvent.click(screen.getByRole("button", { name: "Track options" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: "Cut" }));
  return screen.getByRole("dialog", { name: "Edit song" });
}

function audioOf(dialog: HTMLElement): HTMLAudioElement {
  return dialog.querySelector("audio")!;
}

function value(label: string): string {
  return (screen.getByLabelText(label) as HTMLInputElement).value;
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  useToast.setState({ messages: [] });
  // jsdom has no media playback.
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Cut a track", () => {
  it("takes the times from the audio and sends them", async () => {
    const bodies: unknown[] = [];
    mockFetch({
      "PUT /api/tracks/1/cut": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return track({ youtube_id: "cut00000001", cut: CUT });
      },
    });
    renderWithProviders(
      <>
        <TrackMenu track={track()} />
        <ToastViewport />
      </>,
    );
    const dialog = openCutDialog();
    const audio = audioOf(dialog);
    expect(audio.getAttribute("src")).toBe("/api/tracks/1/stream?v=vid00000001");
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    audio.currentTime = 1.5;
    fireEvent.timeUpdate(audio);
    fireEvent.click(screen.getByRole("button", { name: "Start here" }));
    expect(value("Start")).toBe("0:01.5");
    fireEvent.change(screen.getByLabelText("End"), { target: { value: "0:02" } });
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("End"), { target: { value: "1:00" } });
    fireEvent.click(save);
    await waitFor(() => expect(bodies).toEqual([{ start_ms: 1500, end_ms: 60_000 }]));
    expect(await screen.findByText("Song cut: Song A")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the times of a cut track, plays its whole audio and takes the cut back", async () => {
    const bodies: unknown[] = [];
    mockFetch({
      "PUT /api/tracks/1/cut": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return track();
      },
    });
    renderWithProviders(<TrackMenu track={track({ youtube_id: "cut00000001", cut: CUT, duration_s: 59 })} />);
    const dialog = openCutDialog();
    expect(audioOf(dialog).getAttribute("src")).toBe("/api/tracks/1/stream?v=vid00000001");
    expect([value("Start"), value("End")]).toEqual(["0:01.5", "1:00"]);
    fireEvent.click(screen.getByRole("button", { name: "Undo cut" }));
    await waitFor(() => expect(bodies).toEqual([{ start_ms: 0, end_ms: null }]));
  });

  it("opens the video of a cut track on YouTube", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderWithProviders(<TrackMenu track={track({ youtube_id: "cut00000001", cut: CUT })} />);
    fireEvent.click(screen.getByRole("button", { name: "Track options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open on YouTube" }));
    expect(open.mock.calls[0]![0]).toBe("https://www.youtube.com/watch?v=vid00000001");
  });
});
