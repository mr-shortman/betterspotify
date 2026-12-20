import { describe, expect, it } from "vitest";
import { ApiError } from "../lib/api";
import { errorMessage } from "./errors";

describe("errorMessage", () => {
  it("translates known API error codes", () => {
    expect(errorMessage(new ApiError(404, "track_not_found", "x"), "de")).toBe("Titel nicht gefunden.");
    expect(errorMessage("video_private", "en")).toBe("The video is private.");
  });

  it("falls back to unknown_error", () => {
    expect(errorMessage(new ApiError(500, "weird", "x"), "en")).toBe("Something went wrong.");
    expect(errorMessage(new Error("boom"), "de")).toBe("Etwas ist schiefgelaufen.");
  });
});
