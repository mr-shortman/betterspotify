import { create } from "zustand";

export type PanelName = "queue" | "devices";

interface PanelState {
  /** Column on the right, on phones a bottom sheet. */
  panel: PanelName | null;
  /** The full-screen player. */
  fullOpen: boolean;
  setPanel: (panel: PanelName | null) => void;
  togglePanel: (panel: PanelName) => void;
  setFullOpen: (open: boolean) => void;
}

/** What is open around the player. It exists once, so every button and line opens the same panel. */
export const usePanels = create<PanelState>((set) => ({
  panel: null,
  fullOpen: false,
  setPanel: (panel) => set({ panel }),
  togglePanel: (panel) => set((state) => ({ panel: state.panel === panel ? null : panel })),
  setFullOpen: (fullOpen) => set(fullOpen ? { fullOpen } : { fullOpen, panel: null }),
}));
