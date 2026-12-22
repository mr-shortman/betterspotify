import { describe, expect, it } from "vitest";
import { queryDefaults } from "./App";
import { ApiError } from "./lib/api";

describe("queryDefaults", () => {
  const { retry } = queryDefaults.queries;

  it("retries a failed request once", () => {
    const error = new ApiError(500, "internal_error", "x");
    expect(retry(0, error)).toBe(true);
    expect(retry(1, error)).toBe(false);
    expect(retry(0, new Error("x"))).toBe(true);
  });

  it("leaves retries of YouTube Music to the server", () => {
    expect(retry(0, new ApiError(503, "ytmusic_rate_limited", "x"))).toBe(false);
    expect(retry(0, new ApiError(502, "ytmusic_unavailable", "x"))).toBe(false);
  });
});
