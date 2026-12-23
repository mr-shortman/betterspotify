/**
 * Every app starts with two steps: the address of the server, which the app asks itself (`desktop/pages/setup.html`,
 * `MainActivity.kt`), and these pages. A browser is already at its server, so there is only the login and nothing of this.
 */
import { desktopShell } from "../desktop/shell";
import { defineMessages, useT } from "../i18n";
import { appMismatch, nativeApp } from "../native/app";
import { Button } from "../ui/Button";

const messages = defineMessages({
  en: { step: "Step 2 of 2", server: "Server", change: "Change" },
  de: { step: "Schritt 2 von 2", server: "Server", change: "Ändern" },
});

function inApp(): boolean {
  return desktopShell() !== undefined || nativeApp !== null || appMismatch;
}

export function StepMark() {
  const t = useT(messages);
  if (!inApp()) return null;
  return (
    <div className="mb-4 flex items-center gap-1.5">
      <span className="h-1 w-6 rounded-full bg-accent" />
      <span className="h-1 w-6 rounded-full bg-accent" />
      <span className="ml-1.5 text-sm text-text/75">{t("step")}</span>
    </div>
  );
}

/** Where the password goes, and the way back to step 1. */
export function ChosenServer() {
  const t = useT(messages);
  if (!inApp()) return null;
  const shell = desktopShell();
  return (
    <div className="mt-6 flex items-center justify-between gap-4">
      <p className="min-w-0">
        <span className="block text-sm font-medium">{t("server")}</span>
        <span className="block truncate text-text/75">{window.location.host}</span>
      </p>
      {/* An app that does not fit this server cannot be told to ask for another one. */}
      {!appMismatch && (
        <Button onClick={() => (shell ? shell.changeServer() : nativeApp?.send({ type: "change_server" }))}>
          {t("change")}
        </Button>
      )}
    </div>
  );
}
