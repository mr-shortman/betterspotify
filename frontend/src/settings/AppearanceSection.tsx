/** Settings → Appearance (SPEC §6.5): brightness, color and language. Changes show at once and are saved for the
 * account, so they apply to all devices. */
import type { CSSProperties } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Monitor, Moon, Sun } from "lucide-react";
import { detectLocale, defineMessages, useLocale, useT, type Locale } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { AppColor, Me, Theme } from "../lib/types";
import { currentTrack, usePlayer } from "../player/store";
import { applyTheme, applyTint, FIXED_COLORS, tintFor, type FixedColor, type Tint } from "../theme/appearance";

const messages = defineMessages({
  en: {
    theme: "Brightness",
    system: "System",
    dark: "Dark",
    light: "Light",
    color: "Color",
    cover: "From the cover",
    coverHint: "The app takes the color of the current track.",
    ocean: "Ocean",
    honey: "Honey",
    coral: "Coral",
    fir: "Fir",
    lilac: "Lilac",
    graphite: "Graphite",
    allDevices: "Applies to all your devices.",
    language: "Language",
    languageBrowser: "Browser default",
    languageEn: "English",
    languageDe: "Deutsch",
  },
  de: {
    theme: "Helligkeit",
    system: "System",
    dark: "Dunkel",
    light: "Hell",
    color: "Farbe",
    cover: "Aus dem Cover",
    coverHint: "Die App nimmt die Farbe des laufenden Titels an.",
    ocean: "Ozean",
    honey: "Honig",
    coral: "Koralle",
    fir: "Tanne",
    lilac: "Flieder",
    graphite: "Graphit",
    allDevices: "Gilt für alle deine Geräte.",
    language: "Sprache",
    languageBrowser: "Browserstandard",
    languageEn: "Englisch",
    languageDe: "Deutsch",
  },
});

const THEMES = [
  { value: "system", icon: Monitor },
  { value: "light", icon: Sun },
  { value: "dark", icon: Moon },
] as const satisfies ReadonlyArray<{ value: Theme; icon: unknown }>;

const COVER_SAMPLES: readonly Tint[] = [
  { hue: 5, tint: 1 },
  { hue: 85, tint: 1 },
  { hue: 160, tint: 1 },
  { hue: 232, tint: 1 },
  { hue: 310, tint: 1 },
];

/** A small window in the color of the theme: it sets its own hue, the color names do the rest. */
function Preview({ tint }: { tint: Tint }) {
  const scope = { "--hue": tint.hue, "--tint": tint.tint } as CSSProperties;
  return (
    <span
      aria-hidden="true"
      style={scope}
      className="relative block h-18 overflow-hidden rounded-xl bg-[oklch(0.17_calc(0.028*var(--tint))_var(--hue))] light:bg-[oklch(0.945_calc(0.022*var(--tint))_var(--hue))]"
    >
      <span className="absolute inset-0 top-3 left-1/4 rounded-tl-lg bg-[oklch(0.275_calc(0.046*var(--tint))_var(--hue))] light:bg-[oklch(0.985_calc(0.008*var(--tint))_var(--hue))]" />
      <span className="absolute right-2.5 bottom-2.5 left-[36%] h-3.5 rounded-full bg-[oklch(0.82_calc(0.13*var(--tint))_var(--hue))] light:bg-[oklch(0.48_calc(0.13*var(--tint))_var(--hue))]" />
    </span>
  );
}

export function AppearanceSection({ user }: { user: Me }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const patchMe = useMutation({
    mutationFn: (patch: Partial<Pick<Me, "locale" | "theme" | "color">>) => api.patch<Me>("/api/me", patch),
    onSuccess: (updated) => queryClient.setQueryData(["me"], updated),
    onError: () => {
      applyTheme(user.theme);
      applyColor(user.color);
    },
  });

  function applyColor(color: AppColor) {
    applyTint(tintFor(color, currentTrack(usePlayer.getState())?.cover_color));
  }

  function handleTheme(theme: Theme) {
    applyTheme(theme);
    patchMe.mutate({ theme });
  }

  function handleColor(color: AppColor) {
    applyColor(color);
    patchMe.mutate({ color });
  }

  function handleLocale(value: string) {
    const next = value === "browser" ? null : (value as Locale);
    useLocale.getState().setLocale(next ?? detectLocale(null, navigator.language));
    patchMe.mutate({ locale: next });
  }

  const chosen = "ring-3 ring-accent";
  const other = "ring-2 ring-surface-raised hover:ring-surface-hover";

  return (
    <>
      <section className="space-y-3">
        <h2>{t("theme")}</h2>
        <div role="group" aria-label={t("theme")} className="inline-flex flex-wrap gap-0.5 rounded-full bg-surface-raised p-1">
          {THEMES.map(({ value, icon: Icon }) => (
            <button
              key={value}
              type="button"
              aria-pressed={user.theme === value}
              className={`inline-flex h-10 items-center gap-2 rounded-full px-4 text-sm font-medium ${
                user.theme === value ? "bg-surface text-text" : "text-text-muted hover:text-text"
              }`}
              onClick={() => handleTheme(value)}
            >
              <Icon size={18} aria-hidden="true" />
              {t(value)}
            </button>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h2>{t("color")}</h2>
        <button
          type="button"
          aria-pressed={user.color === "cover"}
          className={`flex w-full items-center gap-4 rounded-2xl p-4 text-left ${user.color === "cover" ? chosen : other}`}
          onClick={() => handleColor("cover")}
        >
          <span aria-hidden="true" className="flex shrink-0 -space-x-3">
            {COVER_SAMPLES.map((sample) => (
              <span
                key={sample.hue}
                style={{ background: `oklch(0.72 0.15 ${sample.hue})` }}
                className="size-9 rounded-xl ring-3 ring-surface"
              />
            ))}
          </span>
          <span>
            <span className="block font-semibold">{t("cover")}</span>
            <span className="block text-sm text-text-muted">{t("coverHint")}</span>
          </span>
        </button>
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
          {(Object.keys(FIXED_COLORS) as FixedColor[]).map((color) => (
            <button
              key={color}
              type="button"
              aria-pressed={user.color === color}
              className={`rounded-2xl p-1.5 text-left ${user.color === color ? chosen : other}`}
              onClick={() => handleColor(color)}
            >
              <Preview tint={FIXED_COLORS[color]} />
              <span className="block px-1.5 pt-2 pb-1 text-sm font-medium">{t(color)}</span>
            </button>
          ))}
        </div>
        <p className="text-sm text-text-muted">{t("allDevices")}</p>
      </section>

      <section className="space-y-3">
        <h2>
          <label htmlFor="settings-language">{t("language")}</label>
        </h2>
        <select
          id="settings-language"
          className="field max-w-xs"
          value={user.locale ?? "browser"}
          onChange={(event) => handleLocale(event.target.value)}
        >
          <option value="browser">{t("languageBrowser")}</option>
          <option value="en">{t("languageEn")}</option>
          <option value="de">{t("languageDe")}</option>
        </select>
      </section>
      {patchMe.isError && (
        <p className="text-sm text-danger" role="alert">
          {errorMessage(patchMe.error, locale)}
        </p>
      )}
    </>
  );
}
