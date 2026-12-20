import { describe, expect, it } from "vitest";
import { swipeDirection } from "./swipe";

describe("swipeDirection", () => {
  it("returns up when the drag moves up beyond the threshold", () => {
    expect(swipeDirection(300, 200, 40)).toBe("up");
  });

  it("returns down when the drag moves down beyond the threshold", () => {
    expect(swipeDirection(200, 300, 80)).toBe("down");
  });

  it("returns null when the drag stays below the threshold", () => {
    expect(swipeDirection(200, 250, 80)).toBeNull();
  });

  it("ignores drags below the threshold and zero movement", () => {
    expect(swipeDirection(200, 200, 40)).toBeNull();
    expect(swipeDirection(100, 139, 40)).toBeNull();
  });
});