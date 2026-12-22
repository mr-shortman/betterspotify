/** The switch "Private" next to every import button, and what it is set to. */
import { Lock } from "lucide-react";
import { create } from "zustand";
import { useMe } from "../auth/useMe";
import { defineMessages, useT } from "../i18n";

const messages = defineMessages({
  en: { label: "Private", hint: "Only you see and hear private songs." },
  de: { label: "Privat", hint: "Private Songs siehst und hörst nur du." },
});

interface PrivateImportState {
  /** What the user chose since the app was opened. All pages share it: whoever switches to private in the search
   * and then opens an album must not import that one for everybody. */
  choice: { userId: number; value: boolean } | null;
  choose: (userId: number, value: boolean) => void;
  /** The default in the settings changed: it counts again. */
  reset: () => void;
}

export const usePrivateImportStore = create<PrivateImportState>((set) => ({
  choice: null,
  choose: (userId, value) => set({ choice: { userId, value } }),
  reset: () => set({ choice: null }),
}));

/** `private` of the next import; undefined while the user is not known, then the server takes the default. */
export function usePrivateImport(): boolean | undefined {
  const me = useMe().data;
  const choice = usePrivateImportStore((state) => state.choice);
  return choice !== null && choice.userId === me?.id ? choice.value : me?.import_private;
}

export function PrivateSwitch({ className = "" }: { className?: string }) {
  const t = useT(messages);
  const me = useMe().data;
  const checked = usePrivateImport() ?? false;
  const choose = usePrivateImportStore((state) => state.choose);
  if (!me) return null;
  return (
    <label
      title={t("hint")}
      className={`flex min-h-11 shrink-0 cursor-pointer items-center gap-2.5 rounded-full bg-surface-raised px-4 font-medium ${className}`}
    >
      <Lock size={16} className={checked ? "text-accent" : "text-text-muted"} aria-hidden="true" />
      {t("label")}
      <input
        type="checkbox"
        className="switch"
        checked={checked}
        onChange={(event) => choose(me.id, event.target.checked)}
      />
    </label>
  );
}
