import { defineMessages, useT } from "../i18n";

const messages = defineMessages({
  en: { title: "Coming soon", body: "This area will be available in one of the next updates." },
  de: { title: "Kommt bald", body: "Dieser Bereich ist in einem der nächsten Updates verfügbar." },
});

export function ComingSoon() {
  const t = useT(messages);
  return (
    <div className="page">
      <h1>{t("title")}</h1>
      <p className="text-text-muted">{t("body")}</p>
    </div>
  );
}
