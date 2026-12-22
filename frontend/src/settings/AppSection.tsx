/** The Android app around this page (SPEC §5.6): its version and the address of the server. */
import { useState } from "react";
import { defineMessages, useT } from "../i18n";
import { appMismatch, nativeApp } from "../native/app";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { InstallSection } from "./InstallSection";

const messages = defineMessages({
  en: {
    title: "Android app",
    version: "Version {version}, connected to {server}",
    mismatch: "This version of the app does not fit the server. Install the current one, until then music stops in the background.",
    change: "Change server",
    changeMessage: "You can enter another address. The downloads on this device are deleted once you connect to another server.",
  },
  de: {
    title: "Android-App",
    version: "Version {version}, verbunden mit {server}",
    mismatch: "Diese Version der App passt nicht zum Server. Installiere die aktuelle, bis dahin stoppt die Musik im Hintergrund.",
    change: "Server wechseln",
    changeMessage: "Du kannst eine andere Adresse eingeben. Sobald du dich mit einem anderen Server verbindest, werden die Downloads auf diesem Gerät gelöscht.",
  },
});

export function AppSection() {
  const t = useT(messages);
  const [open, setOpen] = useState(false);

  if (nativeApp === null && !appMismatch) return <InstallSection />;
  return (
    <section className="space-y-3">
      <h2>{t("title")}</h2>
      {nativeApp === null ? (
        <p className="text-sm text-danger">{t("mismatch")}</p>
      ) : (
        <>
          <p className="text-sm text-text-muted">
            {t("version", { version: nativeApp.config.appVersion, server: window.location.host })}
          </p>
          <Button variant="secondary" onClick={() => setOpen(true)}>
            {t("change")}
          </Button>
          <ConfirmDialog
            open={open}
            title={t("change")}
            message={t("changeMessage")}
            confirmLabel={t("change")}
            onConfirm={() => nativeApp?.send({ type: "change_server" })}
            onClose={() => setOpen(false)}
          />
        </>
      )}
    </section>
  );
}
