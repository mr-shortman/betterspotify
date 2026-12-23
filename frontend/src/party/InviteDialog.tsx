/** Invite users of this server. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Party, UserRef } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { partySync } from "./sync";
import { useAction } from "./useAction";

const messages = defineMessages({
  en: { title: "Invite people", submit: "Invite", there: "Is here", invited: "Invited", nobody: "There is nobody else on this server yet." },
  de: { title: "Leute einladen", submit: "Einladen", there: "Ist dabei", invited: "Eingeladen", nobody: "Auf diesem Server gibt es noch niemand anderen." },
});

export function InviteDialog({ party, onClose }: { party: Party; onClose: () => void }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const { pending, run } = useAction();
  const users = useQuery({ queryKey: ["party", "users"], queryFn: () => api.get<UserRef[]>("/api/party/users") });

  function toggle(id: number) {
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    setChosen(next);
  }

  async function submit() {
    if (await run(() => partySync.change("post", "/invitations", { user_ids: [...chosen] }))) onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("title")}
      footer={
        <Button variant="primary" disabled={pending || chosen.size === 0} onClick={() => void submit()}>
          {t("submit")}
        </Button>
      }
    >
      {users.isError && <p className="text-sm text-danger">{errorMessage(users.error, locale)}</p>}
      {users.data?.length === 0 && <p className="text-text-muted">{t("nobody")}</p>}
      <ul>
        {users.data?.map((user) => {
          const there = party.members.some(({ id }) => id === user.id);
          const invited = party.invited.some(({ id }) => id === user.id);
          return (
            <li key={user.id}>
              <label className="flex min-h-12 items-center gap-3 rounded-2xl px-2 hover:bg-surface-raised">
                <input
                  type="checkbox"
                  className="size-5 shrink-0"
                  checked={there || invited || chosen.has(user.id)}
                  disabled={there || invited}
                  onChange={() => toggle(user.id)}
                />
                <span className="min-w-0 flex-1 truncate font-medium">{user.username}</span>
                {(there || invited) && (
                  <span className="text-sm text-text-muted">{t(there ? "there" : "invited")}</span>
                )}
              </label>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
