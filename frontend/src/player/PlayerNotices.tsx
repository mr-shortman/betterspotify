/** Toasts about the active device and the "Tap to play here" dialog. */
import { useEffect, useState } from "react";
import { defineMessages, translator, useLocale, useT } from "../i18n";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useToast } from "../ui/Toast";
import { usePlayer, type PlayerNotice } from "./store";

const messages = defineMessages({
  en: {
    target_lost: "{name} is no longer connected",
    taken_over: "{name} is used by someone else",
    play_blocked: "Tap play once on {name}",
    transfer_failed: "{name} does not respond",
    tracks_failed: "Stopped: 3 tracks in a row could not be played",
    not_downloaded: "Stopped: the rest is not on this device",
    blockedTitle: "Tap to play here",
    blockedText: "This browser only starts music after you tap once.",
    playHere: "Play here",
  },
  de: {
    target_lost: "{name} ist nicht mehr verbunden",
    taken_over: "{name} wird von jemand anderem benutzt",
    play_blocked: "Tippe auf {name} einmal auf Abspielen",
    transfer_failed: "{name} antwortet nicht",
    tracks_failed: "Angehalten: 3 Titel nacheinander konnten nicht abgespielt werden",
    not_downloaded: "Angehalten: Der Rest ist nicht auf diesem Gerät",
    blockedTitle: "Tippe, um hier abzuspielen",
    blockedText: "Dieser Browser startet Musik erst, nachdem du einmal getippt hast.",
    playHere: "Hier abspielen",
  },
});

/** Only this page itself was blocked when the notice names nobody. */
function blockedHere(notice: PlayerNotice): boolean {
  return notice.code === "play_blocked" && notice.name === null;
}

export function PlayerNotices() {
  const t = useT(messages);
  const notice = usePlayer((state) => state.notice);
  const isPlaying = usePlayer((state) => state.isPlaying);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (notice === null) return;
    if (blockedHere(notice)) {
      setBlocked(true);
      return;
    }
    const translate = translator(messages, useLocale.getState().locale);
    useToast.getState().show(translate(notice.code, { name: notice.name ?? "" }));
  }, [notice]);

  useEffect(() => {
    if (isPlaying) setBlocked(false);
  }, [isPlaying]);

  return (
    <Dialog
      open={blocked}
      onClose={() => setBlocked(false)}
      title={t("blockedTitle")}
      footer={
        <Button
          variant="primary"
          onClick={() => {
            setBlocked(false);
            usePlayer.getState().play();
          }}
        >
          {t("playHere")}
        </Button>
      }
    >
      <p className="text-sm text-text-muted">{t("blockedText")}</p>
    </Dialog>
  );
}
