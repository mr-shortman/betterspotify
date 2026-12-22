import { describe, expect, it } from "vitest";
import { appDeviceName, describeUserAgent } from "./userAgent";

describe("appDeviceName", () => {
  it("finds the name of a native app and nothing else", () => {
    expect(appDeviceName("betterspotify app (Pixel 9 (work))")).toBe("Pixel 9 (work)");
    expect(appDeviceName("Mozilla/5.0 (X11; Linux x86_64)")).toBeNull();
    expect(appDeviceName(null)).toBeNull();
  });
});

describe("describeUserAgent", () => {
  it("recognizes Firefox on Linux", () => {
    const ua = "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0";
    expect(describeUserAgent(ua)).toEqual({ browser: "Firefox", os: "Linux" });
  });

  it("recognizes Chrome on Android", () => {
    const ua =
      "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
    expect(describeUserAgent(ua)).toEqual({ browser: "Chrome", os: "Android" });
  });

  it("recognizes Safari on iPhone", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1";
    expect(describeUserAgent(ua)).toEqual({ browser: "Safari", os: "iPhone" });
  });

  it("recognizes Edge on Windows", () => {
    const ua =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0";
    expect(describeUserAgent(ua)).toEqual({ browser: "Edge", os: "Windows" });
  });

  it("recognizes the desktop app", () => {
    const ua =
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) betterspotify/0.1.0 Chrome/150.0.0.0 Electron/45.6.1 Safari/537.36";
    expect(describeUserAgent(ua)).toEqual({ browser: "betterspotify", os: "Linux" });
  });

  it("returns null for a missing or unknown agent", () => {
    expect(describeUserAgent(null)).toBeNull();
    expect(describeUserAgent("totally-not-a-browser")).toBeNull();
  });
});