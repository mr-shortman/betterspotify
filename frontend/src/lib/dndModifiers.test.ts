import { describe, expect, it } from "vitest";
import { restrictToVerticalAxis } from "./dndModifiers";

describe("restrictToVerticalAxis", () => {
  it("zeroes x while keeping y and scale", () => {
    const transform = { x: 42, y: -17, scaleX: 1.1, scaleY: 0.9 };
    const result = restrictToVerticalAxis({
      transform,
      activatorEvent: null,
      active: null,
      activeNodeRect: null,
      draggingNodeRect: null,
      containerNodeRect: null,
      over: null,
      overlayNodeRect: null,
      scrollableAncestors: [],
      scrollableAncestorRects: [],
      windowRect: null,
    });
    expect(result).toEqual({ x: 0, y: -17, scaleX: 1.1, scaleY: 0.9 });
  });
});
