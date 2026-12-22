/** Settings → Devices, only inside the desktop app (SPEC §5.5): autostart and the server. */
import { useEffect, useState } from "react";
import { desktopShell } from "../desktop/shell";
import { defineMessages, useT } from "../i18n";
import { Button } from "../ui/Button";

const messages = defineMessages({
  en: {
    title: "Desktop app",
    autostart: "Start when you log in",
    autostartHint: "The app starts in the tray, so that this computer can be chosen as a device.",
    server: "Server",
    changeServer: "Change server",
  },
  de: {
    title: "Desktop-App",
    autostart: "Beim Anmelden starten",
    autostartHint: "Die App startet im Tray, damit dieser Computer als Gerät wählbar ist.",
    server: "Server",
    changeServer: "Server wechseln",
  },
});

export function DesktopSection() {
  const t = useT(messages);
  const shell = desktopShell();
  const [autostart, setAutostart] = useState<boolean | null>(null);

  useEffect(() => {
    void shell?.getAutostart().then(setAutostart);
  }, [shell]);

  if (!shell) return null;
  return (
    <section className="space-y-5">
      <h2>{t("title")}</h2>
      <label className="flex items-center justify-between gap-6">
        <span>
          <span className="block font-semibold">{t("autostart")}</span>
          <span className="mt-0.5 block text-sm text-text-muted">{t("autostartHint")}</span>
        </span>
        <input
          type="checkbox"
          className="switch"
          checked={autostart === true}
          disabled={autostart === null}
          onChange={(event) => void shell.setAutostart(event.target.checked).then(setAutostart)}
        />
      </label>
      <div className="flex items-center justify-between gap-6">
        <span className="min-w-0">
          <span className="block font-semibold">{t("server")}</span>
          <span className="mt-0.5 block truncate text-sm text-text-muted">{window.location.host}</span>
        </span>
        <Button onClick={() => shell.changeServer()}>{t("changeServer")}</Button>
      </div>
    </section>
  );
}
