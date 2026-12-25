/** Admin invites: create, copy the link, list open invites and revoke. */
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Plus, X } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import type { Invite } from "../lib/types";
import { QrCode } from "../party/QrCode";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    heading: "Invites",
    create: "Create invite",
    inviteLink: "Invite link",
    qr: "QR code of the invite link",
    copy: "Copy",
    copied: "Copied.",
    copyFallback: "Press Ctrl+C to copy",
    expires: "Expires {when}",
    revoke: "Revoke",
    empty: "No open invites.",
  },
  de: {
    heading: "Einladungen",
    create: "Einladung erstellen",
    inviteLink: "Einladungslink",
    qr: "QR-Code des Einladungslinks",
    copy: "Kopieren",
    copied: "Kopiert.",
    copyFallback: "Strg+C zum Kopieren drücken",
    expires: "Läuft ab {when}",
    revoke: "Widerrufen",
    empty: "Keine offenen Einladungen.",
  },
});

export function InvitesSection() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const [newInvite, setNewInvite] = useState<Invite | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFallback, setCopyFallback] = useState(false);
  const linkInput = useRef<HTMLInputElement>(null);

  const invites = useQuery({
    queryKey: ["admin", "invites"],
    queryFn: () => api.get<Invite[]>("/api/invites"),
  });

  const createInvite = useMutation({
    mutationFn: () => api.post<Invite>("/api/invites"),
    onSuccess: (invite) => {
      setNewInvite(invite);
      setCopied(false);
      setCopyFallback(false);
      void queryClient.invalidateQueries({ queryKey: ["admin", "invites"] });
    },
  });

  const revokeInvite = useMutation({
    mutationFn: (token: string) => api.delete<void>(`/api/invites/${token}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "invites"] });
    },
  });

  function showCopyFallback() {
    // Clipboard API unavailable (e.g. insecure origin): select the text so Ctrl+C works.
    linkInput.current?.select();
    setCopyFallback(true);
  }

  function handleCopy() {
    if (!newInvite) return;
    setCopied(false);
    setCopyFallback(false);
    try {
      void navigator.clipboard
        .writeText(newInvite.url)
        .then(() => setCopied(true))
        .catch(showCopyFallback);
    } catch {
      // navigator.clipboard is undefined on insecure origins: accessing writeText throws synchronously.
      showCopyFallback();
    }
  }

  return (
    <section className="space-y-3">
      <h2>{t("heading")}</h2>
      <Button variant="primary" onClick={() => createInvite.mutate()} disabled={createInvite.isPending}>
        <Plus size={14} aria-hidden="true" />
        {t("create")}
      </Button>
      {createInvite.isError && (
        <p className="text-sm text-danger">{errorMessage(createInvite.error, locale)}</p>
      )}
      {newInvite !== null && (
        <div className="card">
          <label htmlFor="admin-invite-link" className="block text-sm font-medium">
            {t("inviteLink")}
          </label>
          <div className="mt-1 flex gap-2">
            <input
              id="admin-invite-link"
              ref={linkInput}
              readOnly
              className="field min-w-0 flex-1"
              value={newInvite.url}
              onFocus={(event) => event.target.select()}
            />
            <Button variant="secondary" onClick={handleCopy}>
              <Copy size={14} aria-hidden="true" />
              {t("copy")}
            </Button>
          </div>
          {copied && (
            <p className="mt-1 text-sm text-accent" role="status">
              {t("copied")}
            </p>
          )}
          {copyFallback && (
            <p className="mt-1 text-sm text-text-muted" role="status">
              {t("copyFallback")}
            </p>
          )}
          <QrCode value={newInvite.url} label={t("qr")} className="mt-4 w-full max-w-48" />
        </div>
      )}
      {invites.isPending && <Spinner />}
      {invites.isError && (
        <p className="text-sm text-danger">{errorMessage(invites.error, locale)}</p>
      )}
      {invites.data && invites.data.length === 0 && (
        <p className="text-sm text-text-muted">{t("empty")}</p>
      )}
      {revokeInvite.isError && (
        <p className="text-sm text-danger" role="alert">
          {errorMessage(revokeInvite.error, locale)}
        </p>
      )}
      <ul className="space-y-2">
        {(invites.data ?? []).map((invite) => (
          <li
            key={invite.token}
            className="flex items-center justify-between gap-3 rounded-2xl bg-surface-raised px-4 py-3"
          >
            <div className="min-w-0">
              <div className="truncate font-mono text-xs text-text-muted">{invite.token}</div>
              <div className="text-sm text-text-muted">
                {t("expires", { when: formatDateTime(invite.expires_at, locale) })}
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={revokeInvite.isPending}
              onClick={() => revokeInvite.mutate(invite.token)}
            >
              <X size={14} aria-hidden="true" />
              {t("revoke")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}