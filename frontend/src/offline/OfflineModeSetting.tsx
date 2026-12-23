/** Settings → Offline: the switch of the offline mode. */
import { useId, useState } from "react";
import { defineMessages, useT } from "../i18n";
import { useConnection } from "../lib/connection";
import { partyOf, useParty } from "../party/sync";
import { ConfirmDialog } from "../ui/Dialog";
import { offlineSupported } from "./files";
import { offlineModeSupported, switchOfflineMode } from "./mode";
import { useOffline } from "./store";

const messages = defineMessages({
  en: {
    title: "Offline mode",
    hint: "This device uses no internet and only plays what is downloaded on it. Other devices cannot control it meanwhile.",
    empty: "Nothing is downloaded yet, so there would be nothing to play.",
    oldApp: "Update the Android app to use the offline mode.",
    partyTitle: "Leave the party?",
    partyMessage: "In offline mode this device cannot be part of a party.",
    partyConfirm: "Leave and go offline",
  },
  de: {
    title: "Offlinemodus",
    hint: "Dieses Gerät nutzt kein Internet und spielt nur, was darauf heruntergeladen ist. Andere Geräte können es so lange nicht steuern.",
    empty: "Es ist noch nichts heruntergeladen, also gäbe es nichts zu hören.",
    oldApp: "Aktualisiere die Android-App, um den Offlinemodus zu nutzen.",
    partyTitle: "Party verlassen?",
    partyMessage: "Im Offlinemodus kann dieses Gerät nicht in einer Party sein.",
    partyConfirm: "Verlassen und offline gehen",
  },
});

export function OfflineModeSetting() {
  const t = useT(messages);
  const hintId = useId();
  const on = useConnection((state) => state.offlineMode);
  const empty = useOffline((state) => state.available.size === 0);
  const inParty = useParty((state) => partyOf(state) !== null);
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  if (!offlineSupported()) return null;
  const supported = offlineModeSupported();

  async function change(next: boolean) {
    // Saying goodbye to the server takes a moment.
    setWanted(next);
    await switchOfflineMode(next);
    setWanted(null);
  }

  return (
    <section>
      <label className="flex items-center justify-between gap-6">
        <span>
          <span className="block font-semibold">{t("title")}</span>
          <span id={hintId} className="mt-0.5 block text-sm text-text-muted">
            {t("hint")}
            {empty && !on && ` ${t("empty")}`}
          </span>
        </span>
        <input
          type="checkbox"
          className="switch"
          aria-label={t("title")}
          aria-describedby={hintId}
          checked={wanted ?? on}
          disabled={wanted !== null || (!supported && !on)}
          onChange={(event) => {
            if (event.target.checked && inParty) setConfirmOpen(true);
            else void change(event.target.checked);
          }}
        />
      </label>
      {!supported && <p className="mt-2 text-sm">{t("oldApp")}</p>}
      <ConfirmDialog
        open={confirmOpen}
        title={t("partyTitle")}
        message={t("partyMessage")}
        confirmLabel={t("partyConfirm")}
        onConfirm={() => void change(true)}
        onClose={() => setConfirmOpen(false)}
      />
    </section>
  );
}
