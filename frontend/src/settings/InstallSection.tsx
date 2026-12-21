/** PWA install section in the settings (SPEC §6.4). */
import { defineMessages, useT } from "../i18n";
import { useInstallPrompt } from "../lib/installPrompt";
import { Button } from "../ui/Button";

const messages = defineMessages({
  en: {
    title: "Install app",
    install: "Install app",
    iosHint: "On iPhone/iPad: tap Share, then “Add to Home Screen”.",
  },
  de: {
    title: "App installieren",
    install: "App installieren",
    iosHint: "Auf iPhone/iPad: Teilen antippen und dann „Zum Home-Bildschirm“ wählen.",
  },
});

export function InstallSection() {
  const t = useT(messages);
  const { canInstall, install } = useInstallPrompt();

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{t("title")}</h2>
      {canInstall ? (
        <Button variant="primary" onClick={() => void install()}>
          {t("install")}
        </Button>
      ) : (
        <p className="text-sm text-text-muted">{t("iosHint")}</p>
      )}
    </section>
  );
}
