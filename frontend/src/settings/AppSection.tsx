/** How to install the web app; or, in the Android app of version 1, that there is a new one. */
import { defineMessages, useT } from "../i18n";
import { InstallSection } from "./InstallSection";

const messages = defineMessages({
  en: {
    title: "Android app",
    outdated: "This version of the app was only a window around the web app. Install the current one: until then music stops in the background.",
  },
  de: {
    title: "Android-App",
    outdated: "Diese Version der App war nur ein Fenster um die Web-App. Installiere die aktuelle: Bis dahin stoppt die Musik im Hintergrund.",
  },
});

/** Version 1 introduced itself to the page with this object; the native app does not open pages. */
function inOldApp(): boolean {
  return "betterspotifyApp" in window;
}

export function AppSection() {
  const t = useT(messages);

  if (!inOldApp()) return <InstallSection />;
  return (
    <section className="space-y-3">
      <h2>{t("title")}</h2>
      <p className="text-sm text-danger">{t("outdated")}</p>
    </section>
  );
}
