/** Settings → Playback: crossfade between tracks (SPEC §5), a switch and the length in seconds. */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Me } from "../lib/types";
import { MAX_CROSSFADE_S } from "../player/crossfade";

const messages = defineMessages({
  en: {
    crossfade: "Crossfade songs",
    crossfadeHint: "The next song fades in while the current one fades out. Has no effect on iPhone/iPad and speakers.",
    length: "Length of the crossfade",
    seconds: "{count} s",
  },
  de: {
    crossfade: "Titel überblenden",
    crossfadeHint:
      "Der nächste Titel wird eingeblendet, während der aktuelle ausklingt. Hat auf iPhone/iPad und Lautsprechern keine Wirkung.",
    length: "Dauer der Überblendung",
    seconds: "{count} s",
  },
});

const DEFAULT_S = 5;

export function CrossfadeSetting({ user }: { user: Me }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (seconds: number) => api.patch<Me>("/api/me", { crossfade_s: seconds }),
    onSuccess: (updated) => queryClient.setQueryData(["me"], updated),
  });
  const saved = save.isPending ? save.variables : user.crossfade_s;
  const [dragged, setDragged] = useState<number | null>(null);
  const seconds = dragged ?? saved;
  const on = saved > 0;

  const slider = useRef<HTMLInputElement>(null);
  const { mutate } = save;
  useEffect(() => {
    const element = slider.current;
    if (!element) return;
    // React's onChange is the native "input" event; the native "change" event comes on release.
    function onRelease() {
      setDragged(null);
      if (element) mutate(Number(element.value));
    }
    element.addEventListener("change", onRelease);
    return () => element.removeEventListener("change", onRelease);
  }, [on, mutate]);

  const fill = { "--fill": `${((seconds - 1) / (MAX_CROSSFADE_S - 1)) * 100}%` } as CSSProperties;
  return (
    <section className="space-y-3">
      <label className="flex items-center justify-between gap-6">
        <span>
          <span className="block font-semibold">{t("crossfade")}</span>
          <span className="mt-0.5 block text-sm text-text-muted">{t("crossfadeHint")}</span>
        </span>
        <input
          type="checkbox"
          className="switch"
          checked={on}
          onChange={(event) => save.mutate(event.target.checked ? DEFAULT_S : 0)}
        />
      </label>
      {on && (
        <div className="flex items-center gap-4">
          <input
            ref={slider}
            type="range"
            aria-label={t("length")}
            aria-valuetext={t("seconds", { count: seconds })}
            min={1}
            max={MAX_CROSSFADE_S}
            step={1}
            value={seconds}
            onInput={(event) => setDragged(Number(event.currentTarget.value))}
            onChange={() => {}}
            style={fill}
            className="slider flex-1"
          />
          <span aria-hidden="true" className="w-10 text-right text-sm text-text-muted tabular-nums">
            {t("seconds", { count: seconds })}
          </span>
        </div>
      )}
      {save.isError && (
        <p className="text-sm text-danger" role="alert">
          {errorMessage(save.error, locale)}
        </p>
      )}
    </section>
  );
}
