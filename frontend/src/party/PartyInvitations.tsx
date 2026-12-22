/** Invitations of other users, above the content until they are answered. */
import { PartyPopper } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { Button } from "../ui/Button";
import { partySync, useParty } from "./sync";
import { useAction } from "./useAction";

const messages = defineMessages({
  en: { invited: "{name} invites you to a party", join: "Join", decline: "Decline" },
  de: { invited: "{name} lädt dich zu einer Party ein", join: "Beitreten", decline: "Ablehnen" },
});

export function PartyInvitations() {
  const t = useT(messages);
  const invitations = useParty((state) => state.view?.invitations);
  const { pending, run } = useAction();
  return invitations?.map(({ party_id: id, host }) => (
    <div
      key={id}
      role="status"
      className="hero mx-4 mb-2 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl px-4 py-2.5 md:mx-6"
    >
      <PartyPopper size={20} className="shrink-0" aria-hidden="true" />
      <span className="min-w-40 flex-1 font-medium">{t("invited", { name: host.username })}</span>
      <div className="flex gap-2 max-sm:w-full max-sm:justify-end">
        <Button
          variant="tonal"
          size="sm"
          disabled={pending}
          onClick={() => void run(() => partySync.change("post", `/invitations/${id}/decline`))}
        >
          {t("decline")}
        </Button>
        <Button variant="primary" size="sm" disabled={pending} onClick={() => void run(() => partySync.accept(id))}>
          {t("join")}
        </Button>
      </div>
    </div>
  ));
}
