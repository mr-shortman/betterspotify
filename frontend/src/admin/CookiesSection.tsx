/** Admin cookies.txt: status, upload and removal (SPEC §3.5, appendix B "Admin"). */
import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import type { AdminStats } from "../lib/types";
import { Button } from "../ui/Button";

const messages = defineMessages({
  en: {
    heading: "Cookies",
    hint: "A cookies.txt helps with age-restricted videos and with YouTube's bot check.",
    present: "cookies.txt is uploaded.",
    absent: "No cookies.txt uploaded.",
    uploadedAt: "Uploaded {when}",
    upload: "Upload cookies.txt",
    remove: "Remove cookies.txt",
  },
  de: {
    heading: "Cookies",
    hint: "Eine cookies.txt hilft bei Videos mit Altersbeschränkung und bei der Bot-Prüfung von YouTube.",
    present: "cookies.txt ist hochgeladen.",
    absent: "Keine cookies.txt hochgeladen.",
    uploadedAt: "Hochgeladen {when}",
    upload: "cookies.txt hochladen",
    remove: "cookies.txt entfernen",
  },
});

interface CookiesSectionProps {
  cookies: AdminStats["cookies"];
}

export function CookiesSection({ cookies }: CookiesSectionProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);

  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return api.put<void>("/api/admin/cookies", form);
    },
    onSuccess: () => {
      if (fileInput.current) fileInput.current.value = "";
      void queryClient.invalidateQueries({ queryKey: ["admin", "stats"] });
    },
  });

  const remove = useMutation({
    mutationFn: () => api.delete<void>("/api/admin/cookies"),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "stats"] });
    },
  });

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{t("heading")}</h2>
      <p className="text-sm text-text-muted">{t("hint")}</p>
      <p className="text-sm">
        {cookies.present ? t("present") : t("absent")}
        {cookies.present && cookies.uploaded_at !== null && (
          <span className="text-text-muted">
            {" "}
            · {t("uploadedAt", { when: formatDateTime(cookies.uploaded_at, locale) })}
          </span>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="admin-cookies-file" className="text-sm font-medium">
          {t("upload")}
        </label>
        <input
          id="admin-cookies-file"
          ref={fileInput}
          type="file"
          accept=".txt,text/plain"
          className="text-sm"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) upload.mutate(file);
          }}
        />
        {cookies.present && (
          <Button variant="danger" size="sm" disabled={remove.isPending} onClick={() => remove.mutate()}>
            <Trash2 size={14} aria-hidden="true" />
            {t("remove")}
          </Button>
        )}
      </div>
      {(upload.isError || remove.isError) && (
        <p className="text-sm text-red-400" role="alert">
          {errorMessage(upload.error ?? remove.error, locale)}
        </p>
      )}
    </section>
  );
}