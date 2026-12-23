/** How to get Homejam as an app: the Android app of the server on Android phones, the web app everywhere. */
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { api } from "../lib/api";
import { isAndroid } from "../lib/platform";
import type { AndroidApp } from "../lib/types";
import { InstallSection } from "./InstallSection";

const messages = defineMessages({
  en: {
    title: "Android app",
    outdated: "This version of the app was only a window around the web app. Install the current one: until then music stops in the background.",
    outdatedHow: "Open {address} in the browser of this phone and log in. The new app is there in the settings. Delete this one afterwards.",
    download: "Download version {version}",
    hint: "Open the file after the download and allow the browser to install it. Later the app updates itself.",
  },
  de: {
    title: "Android-App",
    outdated: "Diese Version der App war nur ein Fenster um die Web-App. Installiere die aktuelle: Bis dahin stoppt die Musik im Hintergrund.",
    outdatedHow: "Öffne {address} im Browser dieses Handys und melde dich an. Dort steht die neue App in den Einstellungen. Lösche diese danach.",
    download: "Version {version} herunterladen",
    hint: "Öffne die Datei nach dem Herunterladen und erlaube dem Browser, sie zu installieren. Später aktualisiert sich die App selbst.",
  },
});

/** Version 1 introduced itself to the page with this object; the native app does not open pages. */
function inOldApp(): boolean {
  return "betterspotifyApp" in window;
}

function AndroidSection() {
  const t = useT(messages);
  const old = inOldApp();
  const app = useQuery({
    queryKey: ["android-app"],
    queryFn: () => api.get<AndroidApp | null>("/api/apps/android"),
  }).data;
  if (!old && !app) return null;
  return (
    <section className="space-y-3">
      <h2>{t("title")}</h2>
      {old ? (
        <>
          <p className="text-sm text-danger">{t("outdated")}</p>
          {/* Its window cannot load files. */}
          {app && <p className="text-sm wrap-anywhere">{t("outdatedHow", { address: window.location.origin })}</p>}
        </>
      ) : (
        app && (
          <>
            <a
              href="/api/apps/android/file"
              download
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-accent px-5 font-semibold text-on-accent"
            >
              <Download size={18} aria-hidden="true" />
              {t("download", { version: app.version_name })}
            </a>
            <p className="text-sm text-text-muted">{t("hint")}</p>
          </>
        )
      )}
    </section>
  );
}

export function AppSection() {
  return (
    <>
      {(isAndroid() || inOldApp()) && <AndroidSection />}
      {!inOldApp() && <InstallSection />}
    </>
  );
}
