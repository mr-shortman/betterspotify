/** The Android app around this page: its version. */
import { defineMessages, useT } from "../i18n";
import { appMismatch, nativeApp } from "../native/app";
import { InstallSection } from "./InstallSection";

const messages = defineMessages({
  en: {
    title: "Android app",
    version: "Version {version}",
    mismatch: "This version of the app does not fit the server. Install the current one, until then music stops in the background.",
  },
  de: {
    title: "Android-App",
    version: "Version {version}",
    mismatch: "Diese Version der App passt nicht zum Server. Installiere die aktuelle, bis dahin stoppt die Musik im Hintergrund.",
  },
});

export function AppSection() {
  const t = useT(messages);

  if (nativeApp === null && !appMismatch) return <InstallSection />;
  return (
    <section className="space-y-3">
      <h2>{t("title")}</h2>
      {nativeApp === null ? (
        <p className="text-sm text-danger">{t("mismatch")}</p>
      ) : (
        <p className="text-sm text-text-muted">{t("version", { version: nativeApp.config.appVersion })}</p>
      )}
    </section>
  );
}
