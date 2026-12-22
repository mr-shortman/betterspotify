import { create } from "zustand";

/** The device menu exists once in the layout; every device button and line opens the same one. */
export const useDeviceMenu = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
