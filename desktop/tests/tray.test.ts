import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ Menu: {}, nativeImage: {}, Tray: class {} }));

const { trayTemplate, trayTitle } = await import("../src/tray.js");
const { localeFrom, texts } = await import("../src/messages.js");

const actions = () => ({ open: vi.fn(), quit: vi.fn(), restart: vi.fn(), player: vi.fn() });

describe("trayTemplate", () => {
  it("only opens and quits while nothing is loaded", () => {
    const labels = trayTemplate(texts.de, { track: null, isPlaying: false }, null, actions()).map((item) => item.label);
    expect(labels).toEqual(["Homejam öffnen", "Beenden"]);
  });

  it("controls the player", () => {
    const calls = actions();
    const track = { title: "Rock & Roll", artist: "Ada" };
    const playing = trayTemplate(texts.en, { track, isPlaying: true }, null, calls);
    expect(playing.map((item) => item.label)).toEqual([
      "Rock && Roll – Ada",
      "Pause",
      "Next track",
      "Previous track",
      undefined,
      "Open Homejam",
      "Quit",
    ]);
    for (const item of playing.slice(1, 4)) (item.click as () => void)();
    expect(calls.player.mock.calls).toEqual([["toggle"], ["next"], ["previous"]]);
    expect(trayTemplate(texts.en, { track, isPlaying: false }, null, calls)[1]?.label).toBe("Play");
  });

  it("restarts with a version that is ready", () => {
    const calls = actions();
    const items = trayTemplate(texts.en, { track: null, isPlaying: false }, "1.2.3", calls);
    expect(items.map((item) => item.label)).toEqual(["Open Homejam", "Restart with version 1.2.3", "Quit"]);
    (items[1]?.click as () => void)();
    expect(calls.restart).toHaveBeenCalledOnce();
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
