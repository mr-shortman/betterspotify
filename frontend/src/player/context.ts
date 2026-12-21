import type { PlayerContext } from "../lib/types";

export function matchesContext(
  context: PlayerContext,
  type: PlayerContext["type"],
  id: number | null,
): boolean {
  return context.type === type && context.id === id;
}
