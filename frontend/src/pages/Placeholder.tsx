import { defineMessages, useT } from "../i18n";

const messages = defineMessages({
  en: { title: "betterspotify", body: "Project skeleton. Features are added by the tasks in tasks/." },
  de: { title: "betterspotify", body: "Projektgerüst. Die Funktionen kommen mit den Aufgaben in tasks/." },
});

export function Placeholder() {
  const t = useT(messages);
  return (
    <main className="p-8">
      <h1 className="text-2xl font-bold">{t("title")}</h1>
      <p className="text-text-muted mt-2">{t("body")}</p>
    </main>
  );
}
