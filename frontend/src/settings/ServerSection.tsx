/**
 * Settings → Account: which server this is, and the way to another one. The apps ask for the new address themselves.
 * In a browser the web app belongs to its server, so changing means opening the page of the other one; its answer
 * cannot be checked before, because the page may only talk to its own server.
 */
import { useId, useState, type FormEvent } from "react";
import { desktopShell } from "../desktop/shell";
import { defineMessages, useT } from "../i18n";
import { useConnection } from "../lib/connection";
import { isInstalled, openServer, originOf } from "../lib/serverAddress";
import { appMismatch, nativeApp } from "../native/app";
import { Button } from "../ui/Button";
import { ConfirmDialog, Dialog } from "../ui/Dialog";

const messages = defineMessages({
  en: {
    title: "Server",
    change: "Change server",
    appMessage:
      "You can enter another address. The downloads on this device are deleted once you connect to another server.",
    webMessage: "Opens betterspotify on another server. You need an account there. Your login and downloads here stay.",
    installed:
      "The installed app always starts with {server}. For the other server, open its address in the browser and install the app from there.",
    address: "Server address",
    open: "Open",
    cancel: "Cancel",
    invalid: "This is not a valid address.",
    same: "You are already on this server.",
  },
  de: {
    title: "Server",
    change: "Server wechseln",
    appMessage:
      "Du kannst eine andere Adresse eingeben. Sobald du dich mit einem anderen Server verbindest, werden die Downloads auf diesem Gerät gelöscht.",
    webMessage:
      "Öffnet betterspotify auf einem anderen Server. Du brauchst dort ein Konto. Deine Anmeldung und deine Downloads hier bleiben.",
    installed:
      "Die installierte App startet immer mit {server}. Öffne für den anderen Server dessen Adresse im Browser und installiere die App von dort.",
    address: "Serveradresse",
    open: "Öffnen",
    cancel: "Abbrechen",
    invalid: "Das ist keine gültige Adresse.",
    same: "Du bist schon auf diesem Server.",
  },
});

export function ServerSection() {
  const t = useT(messages);
  const [open, setOpen] = useState(false);
  const shell = desktopShell();
  const offlineMode = useConnection((state) => state.offlineMode);
  const close = () => setOpen(false);

  return (
    <section className="flex items-center justify-between gap-6">
      <div className="min-w-0">
        <h2>{t("title")}</h2>
        <p className="mt-0.5 truncate text-sm text-text-muted">{window.location.host}</p>
      </div>
      {/* An app that does not fit this server cannot be told to ask for another one. */}
      {!appMismatch && (
        <Button disabled={offlineMode} onClick={() => (shell ? shell.changeServer() : setOpen(true))}>
          {t("change")}
        </Button>
      )}
      {nativeApp ? (
        <ConfirmDialog
          open={open}
          title={t("change")}
          message={t("appMessage")}
          confirmLabel={t("change")}
          onConfirm={() => nativeApp?.send({ type: "change_server" })}
          onClose={close}
        />
      ) : (
        open && <AddressDialog onClose={close} />
      )}
    </section>
  );
}

function AddressDialog({ onClose }: { onClose: () => void }) {
  const t = useT(messages);
  const id = useId();
  const [address, setAddress] = useState("");
  const [error, setError] = useState<"invalid" | "same" | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    const origin = originOf(address);
    if (origin === null) setError("invalid");
    else if (origin === window.location.origin) setError("same");
    else openServer(origin);
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("change")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="submit" form={`${id}-form`} variant="primary">
            {t("open")}
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="space-y-4" onSubmit={submit} noValidate>
        <p className="text-text-muted">{t("webMessage")}</p>
        {isInstalled() && <p className="text-text-muted">{t("installed", { server: window.location.host })}</p>}
        <div>
          <label htmlFor={`${id}-address`} className="block text-sm font-medium">
            {t("address")}
          </label>
          <input
            id={`${id}-address`}
            className="field mt-1.5"
            inputMode="url"
            autoComplete="url"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="https://music.example.com"
            value={address}
            onChange={(event) => {
              setAddress(event.target.value);
              setError(null);
            }}
          />
        </div>
        {error !== null && (
          <p className="text-sm text-danger" role="alert">
            {t(error)}
          </p>
        )}
      </form>
    </Dialog>
  );
}
