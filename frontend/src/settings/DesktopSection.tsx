/** Settings → Devices, only inside the desktop app: autostart and its version. */
import { useEffect, useState } from "react";
import { desktopShell } from "../desktop/shell";
import { defineMessages, useT } from "../i18n";
import { Button } from "../ui/Button";

const messages = defineMessages({
  en: {
    title: "Desktop app",
    autostart: "Start when you log in",
    autostartHint: "The app starts in the tray, so that this computer can be chosen as a device.",
    version: "Version {version}",
    ready: "Version {version} is ready. It is there after the next start of the app.",
    restart: "Restart",
  },
  de: {
    title: "Desktop-App",
    autostart: "Beim Anmelden starten",
    autostartHint: "Die App startet im Tray, damit dieser Computer als Gerät wählbar ist.",
    version: "Version {version}",
    ready: "Version {version} ist bereit. Sie ist nach dem nächsten Start der App da.",
    restart: "Neu starten",
  },
});

export function DesktopSection() {
  const t = useT(messages);
  const shell = desktopShell();
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [version, setVersion] = useState<{ installed: string; ready: string | null } | null>(null);

  useEffect(() => {
    void shell?.getAutostart().then(setAutostart);
    void shell?.getVersion?.().then(setVersion);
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
      {version && (
        <div className="flex items-center justify-between gap-6">
          <div>
            <p className="font-semibold">{t("version", { version: version.installed })}</p>
            {version.ready && (
              <p className="mt-0.5 text-sm text-text-muted">{t("ready", { version: version.ready })}</p>
            )}
          </div>
          {version.ready && <Button onClick={() => shell.restart?.()}>{t("restart")}</Button>}
        </div>
      )}
    </section>
  );
}
