/** Pure swipe decision (task 038): vertical direction of a drag, or null when the threshold is not reached. */
export function swipeDirection(startY: number, endY: number, threshold: number): "up" | "down" | null {
  const delta = endY - startY;
  if (delta <= -threshold) return "up";
  if (delta >= threshold) return "down";
  return null;
}