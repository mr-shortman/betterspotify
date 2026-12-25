/** Settings → Playback: crossfade between tracks. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Me } from "../lib/types";
import { CrossfadeControl } from "../player/CrossfadeControl";

const messages = defineMessages({
  en: {
    hint: "The next song fades in while the current one fades out. Has no effect in the browser of an iPhone or iPad and on Chromecast, Sonos and DLNA speakers.",
  },
  de: {
    hint: "Der nächste Titel wird eingeblendet, während der aktuelle ausklingt. Wirkt nicht im Browser von iPhone und iPad und nicht auf Chromecast, Sonos und DLNA.",
  },
});

export function CrossfadeSetting({ user }: { user: Me }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (seconds: number) => api.patch<Me>("/api/me", { crossfade_s: seconds }),
    onSuccess: (updated) => queryClient.setQueryData(["me"], updated),
  });
  return (
    <section className="space-y-3">
      <CrossfadeControl
        hint={t("hint")}
        seconds={save.isPending ? save.variables : user.crossfade_s}
        onChange={(seconds) => save.mutate(seconds)}
      />
      {save.isError && (
        <p className="text-sm text-danger" role="alert">
          {errorMessage(save.error, locale)}
        </p>
      )}
    </section>
  );
}
