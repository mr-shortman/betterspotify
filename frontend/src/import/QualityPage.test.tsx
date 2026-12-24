import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { mockFetch, renderWithProviders } from "../test/render";
import { AudioQuality } from "../tracks/AudioQuality";
import { usePrivateImportStore } from "./PrivateSwitch";
import { QualityPage } from "./QualityPage";

const original = {
  codec: "flac", sample_rate: 44100, bit_depth: 16, channels: 2,
  size_bytes: 123000, bitrate_kbps: null, lossless: true, flac: true,
};

const track = {
  title: "Test", id: 8, youtube_id: "first", artist: { name: "Group", id: 1 }, has_cover: false,
  duration_s: 200, stream_codec: "aac", stream_bitrate_kbps: 256, source_audio: null,
};

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  usePrivateImportStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("distinguishes an unknown original from its AAC copy and links only after a choice", async () => {
  const identify = vi.fn(() => [{ id: "recording", title: "Version", artist: "Group", duration_ms: 200000 }]);
  const choose = vi.fn((init?: RequestInit) => ({ ...track, ...JSON.parse(String(init?.body)) }));
  mockFetch({
    "GET /api/quality": () => ({ counts: { all: 1, unknown: 1 }, tracks: [track] }),
    "GET /api/uploads": () => [],
    "POST /api/quality/8/identify": identify,
    "POST /api/quality/8/recording": choose,
  });
  renderWithProviders(<QualityPage />);
  expect(await screen.findByText("Original quality unknown")).toBeTruthy();
  expect(screen.getByText("Compatibility stream · AAC 256 kbps")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Unknown · 1" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Audio details for Test" }));
  expect(identify).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Find recording" }));
  const link = await screen.findByRole("button", { name: "Link" });
  expect(choose).not.toHaveBeenCalled();
  fireEvent.click(link);
  expect((await screen.findByRole("link", { name: "View recording" })).getAttribute("href"))
    .toBe("https://musicbrainz.org/recording/recording");
  expect(JSON.parse(String(choose.mock.calls[0]?.[0]?.body))).toEqual({ version: "first", recording_id: "recording" });
});

it("asks before keeping an automatic private copy of a shared song and submits both versions", async () => {
  const proposed = {
    id: 3, file_name: "test.flac", title: "Test", artist: "Group", duration_s: 200,
    source_audio: original, source_id: "second", auto_private: true,
    existing_track: { ...track, artist: "Group", private: false, source_audio: {
      ...original, codec: "mp3", flac: false, lossless: false, bit_depth: null, bitrate_kbps: 128,
    } },
  };
  const submit = vi.fn((_init?: RequestInit) => new Response(null, { status: 204 }));
  // The test fetch helper strips the query. Only the automatic request returns this file.
  mockFetch({
    "GET /api/auth/me": () => ({ id: 1, import_private: false }),
    "GET /api/quality": () => ({
      counts: { all: 0 }, tracks: [],
      scanner: { private: true, folder: true, drive: true, disc: "reading", track: 2, total: 10 },
    }),
    "GET /api/uploads": vi.fn().mockReturnValueOnce([proposed]).mockReturnValue([]),
    "POST /api/quality/uploads/3": submit,
  });
  renderWithProviders(<QualityPage />);
  expect(await screen.findByText("Lossless version available")).toBeTruthy();
  expect(screen.getByText(/Reading CD · 2 of 10/)).toBeTruthy();
  expect(screen.getByText(/FLAC · 16 bit · 44.1 kHz/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep private copy" }));
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Keep private copy" }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(submit.mock.calls[0]?.[0]?.body))).toEqual({
    source_id: "second", track_id: 8, version: "first", private: true,
  });
});

it("labels the original format in the player even when the device uses the AAC copy", () => {
  useLocale.setState({ locale: "de" });
  renderWithProviders(<AudioQuality audio={{ source_audio: original, stream_codec: "aac" }} compact />);
  expect(screen.getByText("Quelle · FLAC · 16 bit · 44,1 kHz")).toBeTruthy();
});
