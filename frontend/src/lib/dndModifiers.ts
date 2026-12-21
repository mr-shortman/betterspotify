import type { Modifier } from "@dnd-kit/core";

/** Keeps drag transforms on the vertical axis: no horizontal movement while dragging. */
export const restrictToVerticalAxis: Modifier = ({ transform }) => ({ ...transform, x: 0 });
