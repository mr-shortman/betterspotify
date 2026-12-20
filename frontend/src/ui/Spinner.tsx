import { defineMessages, useT } from "../i18n";

const messages = defineMessages({
  en: { loading: "Loading" },
  de: { loading: "Laden" },
});

export function Spinner({ className = "h-5 w-5" }: { className?: string }) {
  const t = useT(messages);
  return (
    <span
      role="status"
      aria-label={t("loading")}
      className={`inline-block animate-spin rounded-full border-2 border-text-muted border-t-transparent ${className}`}
    />
  );
}
