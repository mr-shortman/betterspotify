/** Where the search looks besides the library; this browser remembers it. */
import { create } from "zustand";

const STORAGE_KEY = "bs.search-source";

export type SearchSource = "ytmusic" | "youtube";

function load(): SearchSource {
  try {
    return localStorage.getItem(STORAGE_KEY) === "youtube" ? "youtube" : "ytmusic";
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
