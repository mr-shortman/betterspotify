/** Deletes what the radio remembers about its songs. */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { useToast } from "../ui/Toast";

const messages = defineMessages({
  en: {
    title: "Memory of the radio",
    hint: "The server remembers which songs of the radio you heard, skipped or kept, so that they do not come again for two weeks. Nobody else can see that, not even admins.",
    delete: "Delete",
    confirmTitle: "Delete the memory of the radio?",
    confirmMessage: "Songs you heard or skipped lately can then come again. Songs you kept stay in the library.",
    done: "The radio has forgotten everything.",
  },
  de: {
    title: "Gedächtnis des Radios",
    hint: "Der Server merkt sich, welche Radio-Songs du gehört, übersprungen oder behalten hast, damit sie zwei Wochen lang nicht noch einmal kommen. Das sieht sonst niemand, auch kein Admin.",
    delete: "Löschen",
    confirmTitle: "Gedächtnis des Radios löschen?",
    confirmMessage: "Songs, die du kürzlich gehört oder übersprungen hast, können dann wieder kommen. Behaltene Songs bleiben in der Bibliothek.",
    done: "Das Radio hat alles vergessen.",
  },
});

export function RadioHistorySetting() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const toast = useToast((state) => state.show);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const forget = useMutation({
    mutationFn: () => api.delete<void>("/api/radio/feedback"),
    onSuccess: () => {
      toast(t("done"));
      void queryClient.invalidateQueries({ queryKey: ["radio"] });
    },
    onError: (error) => toast(errorMessage(error, locale)),
  });

  return (
    <section className="flex items-center justify-between gap-6">
      <span>
        <span className="block font-semibold">{t("title")}</span>
        <span className="mt-0.5 block text-sm text-text-muted">{t("hint")}</span>
      </span>
      <Button disabled={forget.isPending} onClick={() => setOpen(true)}>
        {t("delete")}
      </Button>
      <ConfirmDialog
        open={open}
        title={t("confirmTitle")}
        message={t("confirmMessage")}
        confirmLabel={t("delete")}
        danger
        onConfirm={() => forget.mutate()}
        onClose={() => setOpen(false)}
      />
    </section>
  );
}
