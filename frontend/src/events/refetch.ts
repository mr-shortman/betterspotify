/** Collects queries whose data changed and fetches the visible ones again, all at once and not too often. */
import type { QueryClient, QueryKey } from "@tanstack/react-query";

/** While changes keep coming, for example during an import, the pauses get longer. */
const PAUSES_MS = [500, 500, 1000, 2000];
const QUIET_MS = 3000;

function matchesPrefix(queryKey: QueryKey, prefix: QueryKey): boolean {
  return prefix.every((part, index) => queryKey[index] === part);
}

export class Refetcher {
  private pending = new Map<string, QueryKey>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private round = 0;
  private lastAt = -Infinity;

  constructor(private readonly queryClient: QueryClient) {}

  schedule = (keys: QueryKey[]): void => {
    for (const key of keys) this.pending.set(JSON.stringify(key), key);
    if (this.timer !== null || this.pending.size === 0) return;
    this.round = Date.now() - this.lastAt < QUIET_MS ? this.round + 1 : 0;
    this.timer = setTimeout(() => this.flush(), PAUSES_MS[Math.min(this.round, PAUSES_MS.length - 1)]);
  };

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
  }

  private flush(): void {
    const keys = [...this.pending.values()];
    this.pending.clear();
    this.timer = null;
    this.lastAt = Date.now();
    void this.queryClient.invalidateQueries({
      predicate: (query) => keys.some((prefix) => matchesPrefix(query.queryKey, prefix)),
      refetchType: "active",
    });
  }
}
