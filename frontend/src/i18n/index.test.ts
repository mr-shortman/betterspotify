import { describe, expect, it } from "vitest";
import { defineMessages, detectLocale, format, translator } from "./index";

describe("i18n", () => {
  const messages = defineMessages({
    en: { hello: "Hello {name}", tracks: "{count} tracks" },
    de: { hello: "Hallo {name}", tracks: "{count} Titel" },
  });

  it("translates and interpolates", () => {
    expect(translator(messages, "de")("hello", { name: "Ada" })).toBe("Hallo Ada");
    expect(translator(messages, "en")("tracks", { count: 3 })).toBe("3 tracks");
  });

  it("keeps unknown placeholders", () => {
    expect(format("{a} {b}", { a: 1 })).toBe("1 {b}");
  });

  it("detects the locale from storage, then the browser", () => {
    expect(detectLocale("en", "de-DE")).toBe("en");
    expect(detectLocale(null, "de-AT")).toBe("de");
    expect(detectLocale(null, "fr-FR")).toBe("en");
    expect(detectLocale("xx", undefined)).toBe("en");
  });
});
