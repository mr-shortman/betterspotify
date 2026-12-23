/** The sort order chosen for a list; this browser remembers it, on the server the list stays as it is. */
import { create } from "zustand";

const STORAGE_KEY = "bs.sort";

export type SortOrder = "asc" | "desc";

export interface SortChoice<T extends string> {
  by: T;
  order: SortOrder;
}

function load(): Record<string, string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof stored !== "object" || stored === null) return {};
    return Object.fromEntries(Object.entries(stored).filter(([, value]) => typeof value === "string"));
  } catch {
    return {};
  }
}

/** Per list `<by> <order>`; lists in their default order are missing. */
export const useSortChoices = create<{ choices: Record<string, string> }>(() => ({ choices: load() }));

function remember(list: string, choice: string | null): void {
  const { [list]: _old, ...others } = useSortChoices.getState().choices;
  const choices = choice === null ? others : { ...others, [list]: choice };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(choices));
  } catch {
    // storage unavailable: keep in memory only
  }
  useSortChoices.setState({ choices });
}

/** `orders` has the order every criterion starts with; the first one is the default. */
export function useSortChoice<T extends string>(
  list: string,
  orders: readonly [SortChoice<T>, ...SortChoice<T>[]],
): { sort: SortChoice<T>; setBy: (by: T) => void; flip: () => void } {
  const [by, order] = useSortChoices((state) => state.choices[list])?.split(" ") ?? [];
  const first = orders[0];
  const known = orders.find((choice) => choice.by === by);
  const sort: SortChoice<T> = known ? { by: known.by, order: order === "desc" ? "desc" : "asc" } : first;

  function set(next: SortChoice<T>) {
    remember(list, next.by === first.by && next.order === first.order ? null : `${next.by} ${next.order}`);
  }

  return {
    sort,
    setBy: (next) => set(orders.find((choice) => choice.by === next) ?? first),
    flip: () => set({ by: sort.by, order: sort.order === "asc" ? "desc" : "asc" }),
  };
}
