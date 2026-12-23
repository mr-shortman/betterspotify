/** Default of the switch "Private" at every import. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { usePrivateImportStore } from "../import/PrivateSwitch";
import { api } from "../lib/api";
import type { Me } from "../lib/types";

const messages = defineMessages({
  en: {
    title: "Import songs privately",
    hint: "Only you see and hear private songs. This is the default for new imports, also from the iPhone shortcut; you can change it at every import.",
  },
  de: {
    title: "Songs privat importieren",
    hint: "Private Songs siehst und hörst nur du. Das ist die Vorgabe für neue Importe, auch vom iPhone-Kurzbefehl; du kannst sie bei jedem Import ändern.",
  },
});

export function PrivateImportSetting({ user }: { user: Me }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: (value: boolean) => api.patch<Me>("/api/me", { import_private: value }),
    onSuccess: (me) => {
      usePrivateImportStore.getState().reset();
      queryClient.setQueryData(["me"], me);
    },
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
          checked={change.isPending ? change.variables : user.import_private}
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
