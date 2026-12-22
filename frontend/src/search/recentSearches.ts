/** The last searches of this browser, shown while the field is empty. */
import { create } from "zustand";

const STORAGE_KEY = "bs.searches";
const LIMIT = 8;

function load(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

function save(entries: string[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // storage unavailable: keep in memory only
  }
}

interface RecentSearches {
  entries: string[];
  add: (query: string) => void;
  clear: () => void;
}

export const useRecentSearches = create<RecentSearches>((set, get) => ({
  entries: load(),
  add: (query) => {
    const text = query.trim();
    if (text.length < 2) return;
    // "losing my" and then "losing my religion" is one search that was still being typed.
    const others = get().entries.filter((entry) => !text.toLowerCase().startsWith(entry.toLowerCase()));
    const entries = [text, ...others].slice(0, LIMIT);
    save(entries);
    set({ entries });
  },
  clear: () => {
    save([]);
    set({ entries: [] });
  },
}));
