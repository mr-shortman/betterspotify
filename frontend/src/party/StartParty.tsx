/** Starts a party from the "Devices" panel: only for invited users, or also for guests by link. */
import { useState } from "react";
import { Link2, Lock, PartyPopper, type LucideIcon } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { partySync } from "./sync";
import { useAction } from "./useAction";

const messages = defineMessages({
  en: {
    start: "Start a party",
    hint: "Everybody in the party changes the same queue. It begins with yours.",
    who: "Who can join?",
    internal: "Only invited people",
    internalHint: "You invite users of this server.",
    public: "Also guests with the link",
    publicHint: "They need no account and can add songs of the shared library. You can change this later.",
    submit: "Start",
  },
  de: {
    start: "Party starten",
    hint: "Alle in der Party ändern dieselbe Warteschlange. Sie beginnt mit deiner.",
    who: "Wer kann mitmachen?",
    internal: "Nur Eingeladene",
    internalHint: "Du lädst Nutzer dieses Servers ein.",
    public: "Auch Gäste mit dem Link",
    publicHint:
      "Sie brauchen kein Konto und können Songs der gemeinsamen Bibliothek hinzufügen. Das lässt sich später ändern.",
    submit: "Starten",
  },
});

export function StartParty() {
  const t = useT(messages);
  const [open, setOpen] = useState(false);
  const [isPublic, setPublic] = useState(false);
  const { pending, run } = useAction();

  const choices: ReadonlyArray<{ value: boolean; icon: LucideIcon; title: string; hint: string }> = [
    { value: false, icon: Lock, title: t("internal"), hint: t("internalHint") },
    { value: true, icon: Link2, title: t("public"), hint: t("publicHint") },
  ];

  return (
    <>
      <Button className="mt-4 w-full" onClick={() => setOpen(true)}>
        <PartyPopper size={18} aria-hidden="true" />
        {t("start")}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t("start")}
        footer={
          <Button
            variant="primary"
            disabled={pending}
            onClick={() => void run(() => partySync.change("post", "", { public: isPublic }))}
          >
            {t("submit")}
          </Button>
        }
      >
        <p className="text-text-muted">{t("hint")}</p>
        <fieldset className="mt-5">
          <legend className="font-semibold">{t("who")}</legend>
          {choices.map(({ value, icon: Icon, title, hint }) => (
            <label key={title} className="card mt-2.5 flex cursor-pointer items-center gap-3.5">
              <Icon size={20} aria-hidden="true" className="shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{title}</span>
                <span className="block text-sm text-text-muted">{hint}</span>
              </span>
              <input
                type="radio"
                name="party-privacy"
                className="size-5 shrink-0"
                checked={isPublic === value}
                onChange={() => setPublic(value)}
              />
            </label>
          ))}
        </fieldset>
      </Dialog>
    </>
  );
}
