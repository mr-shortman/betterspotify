/** Where the search looks besides the library; this browser remembers it. */
import { create } from "zustand";

const STORAGE_KEY = "bs.search-source";

export const SEARCH_SOURCES = ["ytmusic", "youtube", "soundcloud"] as const;
export type SearchSource = (typeof SEARCH_SOURCES)[number];

function load(): SearchSource {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return SEARCH_SOURCES.find((source) => source === stored) ?? "ytmusic";
  } catch {
    return "ytmusic";
  }
}

export const useSearchSource = create<{ source: SearchSource; setSource: (source: SearchSource) => void }>((set) => ({
  source: load(),
  setSource: (source) => {
    try {
      localStorage.setItem(STORAGE_KEY, source);
    } catch {
      // storage unavailable: keep in memory only
    }
    set({ source });
  },
}));
