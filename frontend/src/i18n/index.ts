/**
 * Minimal i18n (SPEC section 6.3): every feature keeps its own messages next to its code via `defineMessages`,
 * so tasks never edit a shared dictionary. The German object must have exactly the English keys; TypeScript
 * enforces that.
 *
 *   const messages = defineMessages({
 *     en: { title: "Import", tracks: "{count} tracks" },
 *     de: { title: "Importieren", tracks: "{count} Titel" },
 *   });
 *   const t = useT(messages);
 *   t("tracks", { count: 3 });
 */
import { create } from "zustand";

export type Locale = "en" | "de";
export const LOCALES: readonly Locale[] = ["en", "de"];

type Messages<E extends Record<string, string>> = { en: E; de: { [K in keyof E]: string } };
type Vars = Record<string, string | number>;
export type Translate<E extends Record<string, string>> = (key: keyof E & string, vars?: Vars) => string;

export function defineMessages<const E extends Record<string, string>>(messages: Messages<E>): Messages<E> {
  return messages;
}

export function format(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

export function detectLocale(stored: string | null, browserLanguage: string | undefined): Locale {
  if (stored === "en" || stored === "de") return stored;
  return browserLanguage?.toLowerCase().startsWith("de") ? "de" : "en";
}

const STORAGE_KEY = "bs.locale";

function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

interface LocaleState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

export const useLocale = create<LocaleState>((set) => ({
  locale: detectLocale(readStored(), typeof navigator === "undefined" ? undefined : navigator.language),
  setLocale: (locale) => {
    try {
      localStorage.setItem(STORAGE_KEY, locale);
    } catch {
      // storage unavailable: keep in memory only
    }
    document.documentElement.lang = locale;
    set({ locale });
  },
}));

export function translator<E extends Record<string, string>>(messages: Messages<E>, locale: Locale): Translate<E> {
  return (key, vars) => format(messages[locale][key] ?? messages.en[key], vars);
}

export function useT<E extends Record<string, string>>(messages: Messages<E>): Translate<E> {
  const locale = useLocale((s) => s.locale);
  return translator(messages, locale);
}
