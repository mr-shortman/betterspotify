/** Small transient messages at the bottom right (SPEC §6.2 feedback, task 031). Auto-hide after 3 s. */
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
      className="pointer-events-none fixed bottom-[calc(8rem+env(safe-area-inset-bottom))] right-4 z-50 flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-2 md:bottom-24"
    >
      {messages.map((toast) => (
        <div
          key={toast.id}
          className="pointer-events-auto rounded-md border border-surface-hover bg-surface-raised px-4 py-2 text-sm shadow-lg"
        >
          {toast.message}
        </div>
      ))}
    </div>
  );
}
