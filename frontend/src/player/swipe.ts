/** Pure swipe decision: vertical direction of a drag, or null when the threshold is not reached. */
export function swipeDirection(startY: number, endY: number, threshold: number): "up" | "down" | null {
  const delta = endY - startY;
  if (delta <= -threshold) return "up";
  if (delta >= threshold) return "down";
  return null;
}

/** Whether a finger moves sideways and not up or down; null while that is open. */
export function isSideways(x: number, y: number): boolean | null {
  if (Math.max(Math.abs(x), Math.abs(y)) < 10) return null;
  return Math.abs(x) > Math.abs(y);
}

/** Whether a finger on a row swipes to the right; false for scrolling and other directions, null while that is open. */
export function rowSwipe(x: number, y: number): boolean | null {
  const sideways = isSideways(x, y);
  return sideways === null ? null : sideways && x > 0;
}
