/** Permission for analyzers of admins to get the private songs of this user. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Me } from "../lib/types";

const messages = defineMessages({
  en: {
    title: "Have my private songs analyzed",
    hint: "Only then does the search by sound find them. They go to the computer on which an admin runs the analyzer, so that person could notice them. In the app they stay visible only to you.",
  },
  de: {
    title: "Meine privaten Songs analysieren lassen",
    hint: "Nur dann findet sie die Klangsuche. Sie gehen dafür an den Rechner, auf dem ein Admin den Analyzer betreibt. Diese Person könnte sie also bemerken. In der App siehst weiterhin nur du sie.",
  },
});

export function AnalyzePrivateSetting({ user }: { user: Me }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: (value: boolean) => api.patch<Me>("/api/me", { analyze_private: value }),
    onSuccess: (me) => queryClient.setQueryData(["me"], me),
  });

  return (
    <section className="space-y-2">
      <label className="flex items-center justify-between gap-6">
        <span>
          <span className="block font-semibold">{t("title")}</span>
          <span className="mt-0.5 block text-sm text-text-muted">{t("hint")}</span>
        </span>
        <input
          type="checkbox"
          className="switch"
          checked={change.isPending ? change.variables : user.analyze_private}
          onChange={(event) => change.mutate(event.target.checked)}
        />
      </label>
      {change.isError && (
        <p className="text-sm text-danger" role="alert">
          {errorMessage(change.error, locale)}
        </p>
      )}
    </section>
  );
}
