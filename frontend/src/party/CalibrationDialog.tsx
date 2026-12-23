/** Opens on every device that ticks: each one is matched with its own slider. */
import { useEffect, useState } from "react";
import { defineMessages, useT } from "../i18n";
import { usePlayer } from "../player/store";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { OffsetSlider } from "./OffsetSlider";
import { partyOf, partySync, useParty } from "./sync";

const messages = defineMessages({
  en: {
    title: "Match by ear",
    text: "All devices tick at the same time. When you hear a double tick, move the slider of the device that is late, until it sounds like one.",
    tip: "Put the devices next to each other. With Bluetooth it is usually 100 to 300 ms. With more than two devices, match them one after the other.",
    done: "Done",
    doneHint: "The ticking stops on all devices and the music goes on.",
  },
  de: {
    title: "Nach Gehör abgleichen",
    text: "Alle Geräte ticken gleichzeitig. Hörst du ein doppeltes Ticken, verschiebe den Regler an dem Gerät, das zu spät ist, bis es wie ein einziges klingt.",
    tip: "Stell die Geräte nebeneinander. Bei Bluetooth sind es meist 100 bis 300 ms. Bei mehr als zwei Geräten gleichst du sie nacheinander ab.",
    done: "Fertig",
    doneHint: "Das Ticken hört auf allen Geräten auf und die Musik geht weiter.",
  },
});

export function CalibrationDialog() {
  const t = useT(messages);
  const startedAt = useParty((state) => partyOf(state)?.calibration_at_ms ?? null);
  const speaking = usePlayer((state) => state.speaking);
  // Closing only hides it here: the other devices are not done yet.
  const [hidden, setHidden] = useState(false);

  useEffect(() => setHidden(false), [startedAt]);

  return (
    <Dialog
      open={startedAt !== null && speaking && !hidden}
      onClose={() => setHidden(true)}
      title={t("title")}
      footer={
        <Button variant="primary" onClick={() => void partySync.calibrate(false)}>
          {t("done")}
        </Button>
      }
    >
      <p>{t("text")}</p>
      <div className="my-5">
        <OffsetSlider />
      </div>
      <p className="text-sm text-text-muted">{t("tip")}</p>
      <p className="mt-2 text-sm text-text-muted">{t("doneHint")}</p>
    </Dialog>
  );
}
