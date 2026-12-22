/** Small transient messages above the player (SPEC §6.2 feedback, task 031). Auto-hide after 3 s. */
import { create } from "zustand";

export const TOAST_HIDE_MS = 3000;

export interface ToastMessage {
  id: number;
  message: string;
}

interface ToastState {
  messages: ToastMessage[];
  show: (message: string) => void;
  dismiss: (id: number) => void;
}

let nextId = 1;

export const useToast = create<ToastState>((set) => ({
  messages: [],
  show: (message) => {
    const id = nextId;
    nextId += 1;
    set((state) => ({ messages: [...state.messages, { id, message }] }));
    setTimeout(() => {
      set((state) => ({ messages: state.messages.filter((toast) => toast.id !== id) }));
    }, TOAST_HIDE_MS);
  },
  dismiss: (id) => set((state) => ({ messages: state.messages.filter((toast) => toast.id !== id) })),
}));

export function ToastViewport() {
  const messages = useToast((state) => state.messages);
  if (messages.length === 0) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-[calc(11rem+env(safe-area-inset-bottom))] z-50 flex flex-col items-center gap-2 md:bottom-32"
    >
      {messages.map((toast) => (
        <div
          key={toast.id}
          className="pointer-events-auto max-w-md rounded-3xl bg-text px-5 py-3 text-center text-sm font-medium text-canvas shadow-float"
        >
          {toast.message}
        </div>
      ))}
    </div>
  );
}
