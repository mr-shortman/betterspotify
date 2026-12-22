import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ Menu: {}, nativeImage: {}, Tray: class {} }));

const { trayTemplate, trayTitle } = await import("../src/tray.js");
const { localeFrom, texts } = await import("../src/messages.js");

const actions = () => ({ open: vi.fn(), quit: vi.fn(), player: vi.fn() });

describe("trayTemplate", () => {
  it("only opens and quits while nothing is loaded", () => {
    const labels = trayTemplate(texts.de, { track: null, isPlaying: false }, actions()).map((item) => item.label);
    expect(labels).toEqual(["betterspotify öffnen", "Beenden"]);
  });

  it("controls the player", () => {
    const calls = actions();
    const track = { title: "Rock & Roll", artist: "Ada" };
    const playing = trayTemplate(texts.en, { track, isPlaying: true }, calls);
    expect(playing.map((item) => item.label)).toEqual([
      "Rock && Roll – Ada",
      "Pause",
      "Next track",
      "Previous track",
      undefined,
      "Open betterspotify",
      "Quit",
    ]);
    for (const item of playing.slice(1, 4)) (item.click as () => void)();
    expect(calls.player.mock.calls).toEqual([["toggle"], ["next"], ["previous"]]);
    expect(trayTemplate(texts.en, { track, isPlaying: false }, calls)[1]?.label).toBe("Play");
  });

  it("shortens long titles", () => {
    expect(trayTitle({ title: "x".repeat(100), artist: "Ada" })).toHaveLength(60);
  });
});

describe("localeFrom", () => {
  it("is German for every German and English otherwise", () => {
    expect(["de", "de-AT", "en-US", "fr", ""].map(localeFrom)).toEqual(["de", "de", "en", "en", "en"]);
  });
});
