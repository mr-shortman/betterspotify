import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { fakeTrack } from "../test/fakePlayerServer";
import { mockFetch, renderWithProviders } from "../test/render";
import type { TrackAnalysis } from "../lib/types";
import { EditTrackDialog } from "./EditTrackDialog";

const track = fakeTrack(1, { title: "Song A", status: "ready" });
const written: TrackAnalysis = {
  analyzed: true,
  description: "Mood: Calm",
  edited: false,
  original: "Mood: Calm",
};
let analysis: TrackAnalysis;
let calls: { path: string; body: unknown }[];
let pause: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  calls = [];
  analysis = written;
  useLocale.setState({ locale: "en" });
  // jsdom has no media playback.
  pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  const record = (path: string) => (init?: RequestInit) => {
    calls.push({ path, body: JSON.parse(String(init?.body)) });
    return track;
  };
  mockFetch({
    "PATCH /api/tracks/1": record("details"),
    "POST /api/tracks/1/source": record("source"),
    "GET /api/tracks/1/analysis": () => analysis,
    "PUT /api/tracks/1/analysis": (init?: RequestInit) => {
      record("analysis")(init);
      const { description } = JSON.parse(String(init?.body)) as { description: string | null };
      analysis = { ...written, description: description ?? written.original, edited: description !== null };
      return analysis;
    },
    "GET /api/tracks/1/covers": () => [],
    "GET /api/tracks/1/covers/search": () => [],
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = (section: string) => fireEvent.click(screen.getByRole("button", { name: section }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = (name = "Save") => fireEvent.click(screen.getByRole("button", { name }));

describe("EditTrackDialog", () => {
  it("shows one section at a time and starts with the details", async () => {
    renderWithProviders(<EditTrackDialog open onClose={() => undefined} track={track} />);
    expect(screen.getByRole("button", { name: "Details" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
    open("Cover");
    expect(await screen.findByRole("button", { name: "No cover" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
  });

  it("keeps what was typed and goes to the unsaved section before it closes", async () => {
    const onClose = vi.fn();
    renderWithProviders(<EditTrackDialog open onClose={onClose} track={track} />);
    type("Title", "Song B");
    open("Source");
    type("YouTube link", "https://youtu.be/dQw4w9WgXcQ");
    save("Replace");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Details" }).getAttribute("aria-pressed")).toBe("true"),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText<HTMLInputElement>("Title").value).toBe("Song B");
    save();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(calls).toEqual([
      { path: "source", body: { url: "https://youtu.be/dQw4w9WgXcQ" } },
      { path: "details", body: { title: "Song B" } },
    ]);
  });

  it("drops the times of a cut when the audio they belong to is replaced", async () => {
    const onClose = vi.fn();
    renderWithProviders(<EditTrackDialog open onClose={onClose} track={track} />);
    open("Cut");
    type("Start", "0:10");
    open("Source");
    type("YouTube link", "https://youtu.be/dQw4w9WgXcQ");
    save("Replace");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("stops the audio of the cut when another section is opened", () => {
    renderWithProviders(<EditTrackDialog open onClose={() => undefined} track={track} />);
    open("Cut");
    pause.mockClear();
    open("Details");
    expect(pause).toHaveBeenCalledOnce();
  });

  it("shows the description of the analyzer and saves another one", async () => {
    const onClose = vi.fn();
    renderWithProviders(<EditTrackDialog open onClose={onClose} track={track} />);
    open("Analysis");
    expect((await screen.findByLabelText<HTMLTextAreaElement>("Description")).value).toBe("Mood: Calm");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    type("Description", " Mood: Wild ");
    save();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(calls).toEqual([{ path: "analysis", body: { description: "Mood: Wild" } }]);
  });

  it("brings the description of the analyzer back", async () => {
    analysis = { ...written, description: "Mood: Wild", edited: true };
    renderWithProviders(<EditTrackDialog open onClose={() => undefined} track={track} />);
    open("Analysis");
    fireEvent.click(await screen.findByRole("button", { name: "Restore" }));
    await waitFor(() => expect(calls).toEqual([{ path: "analysis", body: { description: null } }]));
  });

  it("lets a song without analysis be described", async () => {
    analysis = { analyzed: false, description: null, edited: false, original: null };
    renderWithProviders(<EditTrackDialog open onClose={() => undefined} track={track} />);
    open("Analysis");
    expect(await screen.findByText(/has not been analyzed yet/)).toBeTruthy();
    type("Description", "Mood: Wild");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false);
  });

  it("offers no cut before the song is there", () => {
    renderWithProviders(<EditTrackDialog open onClose={() => undefined} track={{ ...track, status: "failed" }} />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Cut" }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Source" }).disabled).toBe(false);
  });
});
