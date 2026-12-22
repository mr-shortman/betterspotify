/** The address for guests as a QR code and a link. */
import { useRef, useState } from "react";
import { Copy, RefreshCw, Share2 } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { QrCode } from "./QrCode";
import { partySync } from "./sync";
import { useAction } from "./useAction";

const messages = defineMessages({
  en: {
    title: "Link for guests",
    hint: "Whoever has this link can add songs of the shared library until the party ends. No account needed.",
    qr: "QR code of the link",
    link: "Link",
    copy: "Copy",
    copied: "Copied",
    copyFallback: "Press Ctrl+C to copy",
    share: "Share",
    renew: "New link",
    renewHint: "The old link stops working. Guests who are already here stay.",
  },
  de: {
    title: "Link für Gäste",
    hint: "Wer diesen Link hat, kann bis zum Ende der Party Songs der gemeinsamen Bibliothek hinzufügen. Ein Konto ist nicht nötig.",
    qr: "QR-Code des Links",
    link: "Link",
    copy: "Kopieren",
    copied: "Kopiert",
    copyFallback: "Strg+C zum Kopieren drücken",
    share: "Teilen",
    renew: "Neuer Link",
    renewHint: "Der alte Link funktioniert dann nicht mehr. Gäste, die schon da sind, bleiben.",
  },
});

export function guestUrl(link: string): string {
  return `${window.location.origin}/party/${link}`;
}

export function ShareDialog({ link, isHost, onClose }: { link: string; isHost: boolean; onClose: () => void }) {
  const t = useT(messages);
  const url = guestUrl(link);
  const field = useRef<HTMLInputElement>(null);
  const [copy, setCopy] = useState<"copied" | "copyFallback" | null>(null);
  const { pending, run } = useAction();

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopy("copied");
    } catch {
      // Not available on insecure origins: select the text, so that Ctrl+C works.
      field.current?.select();
      setCopy("copyFallback");
    }
  }

  return (
    <Dialog open onClose={onClose} title={t("title")}>
      <p className="text-text-muted">{t("hint")}</p>
      <QrCode value={url} label={t("qr")} className="mx-auto mt-5 w-full max-w-64" />
      <input
        ref={field}
        readOnly
        aria-label={t("link")}
        value={url}
        className="field mt-5 text-sm"
        onFocus={(event) => event.target.select()}
      />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => void handleCopy()}>
          <Copy size={16} aria-hidden="true" />
          {t("copy")}
        </Button>
        {typeof navigator.share === "function" && (
          <Button onClick={() => void navigator.share({ url }).catch(() => {})}>
            <Share2 size={16} aria-hidden="true" />
            {t("share")}
          </Button>
        )}
        {isHost && (
          <Button
            variant="ghost"
            disabled={pending}
            onClick={() => {
              setCopy(null);
              void run(() => partySync.change("put", "/privacy", { public: true, renew: true }));
            }}
          >
            <RefreshCw size={16} aria-hidden="true" />
            {t("renew")}
          </Button>
        )}
      </div>
      <p role="status" className="mt-2 min-h-5 text-sm text-text-muted">
        {copy !== null ? t(copy) : isHost ? t("renewHint") : ""}
      </p>
    </Dialog>
  );
}
