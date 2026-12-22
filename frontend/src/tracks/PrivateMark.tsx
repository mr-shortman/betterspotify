import { Lock } from "lucide-react";
import { defineMessages, useT } from "../i18n";

const messages = defineMessages({
  en: { private: "Private: only you see this" },
  de: { private: "Privat: das siehst nur du" },
});

/** Small lock at a private track or import. */
export function PrivateMark() {
  const t = useT(messages);
  return (
    <span title={t("private")} className="inline-flex shrink-0">
      <Lock size={14} role="img" aria-label={t("private")} />
    </span>
  );
}
