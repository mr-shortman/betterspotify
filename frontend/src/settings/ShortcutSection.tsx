/** API tokens and iOS shortcut instructions in the settings (SPEC §3.8, §6.2). */
import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Plus, Trash2 } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatRelative } from "../lib/format";
import type { ApiToken, ApiTokenCreated } from "../lib/types";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    heading: "Share from the iPhone",
    intro: "With a shortcut you import a YouTube link from the share menu.",
    nameLabel: "Token name",
    create: "Create token",
    tokenLabel: "Token",
    tokenOnce: "Copy it now. It is not shown again.",
    addressLabel: "Address",
    copy: "Copy",
    copied: "Copied.",
    copyFallback: "Press Ctrl+C to copy",
    lastUsed: "Last used {when}",
    neverUsed: "Never used",
    empty: "No tokens yet.",
    delete: "Delete",
    deleteTitle: "Delete token",
    deleteMessage: "Shortcuts with this token stop working.",
    howTo: "How to build the shortcut",
    step1:
      'Open the Shortcuts app on the iPhone and create a new shortcut named "betterspotify".',
    step2: 'In its details turn on "Show in Share Sheet" and accept only URLs and text.',
    step3: 'Add the action "Get Contents of URL" and enter the address above. Method: POST.',
    step4: 'Add a header: key "Authorization", value "Bearer", a space, then your token.',
    step5: 'Request body: JSON, with a text field "url" whose value is "Shortcut Input".',
    step6: 'Add "Get Dictionary Value" for the key "title", then "Show Notification" with that value.',
    step7: "In YouTube tap Share, then betterspotify. The iPhone must be connected to Tailscale.",
  },
  de: {
    heading: "Teilen vom iPhone",
    intro: "Mit einem Kurzbefehl importierst du einen YouTube-Link aus dem Teilen-Menü.",
    nameLabel: "Token-Name",
    create: "Token erstellen",
    tokenLabel: "Token",
    tokenOnce: "Kopiere ihn jetzt. Er wird nicht noch einmal angezeigt.",
    addressLabel: "Adresse",
    copy: "Kopieren",
    copied: "Kopiert.",
    copyFallback: "Strg+C zum Kopieren drücken",
    lastUsed: "Zuletzt genutzt {when}",
    neverUsed: "Nie genutzt",
    empty: "Noch keine Tokens.",
    delete: "Löschen",
    deleteTitle: "Token löschen",
    deleteMessage: "Kurzbefehle mit diesem Token funktionieren dann nicht mehr.",
    howTo: "So baust du den Kurzbefehl",
    step1:
      "Öffne auf dem iPhone die App „Kurzbefehle“ und erstelle einen neuen Kurzbefehl namens „betterspotify“.",
    step2: "Schalte in den Details „Im Share-Sheet anzeigen“ ein und akzeptiere nur URLs und Text.",
    step3:
      "Füge die Aktion „Inhalte von URL abrufen“ hinzu und trage die Adresse von oben ein. Methode: POST.",
    step4:
      "Füge einen Header hinzu: Schlüssel „Authorization“, Wert „Bearer“, ein Leerzeichen, dann dein Token.",
    step5:
      "Haupttext der Anfrage: JSON, mit einem Textfeld „url“ und dem Wert „Kurzbefehleingabe“.",
    step6:
      "Füge „Wörterbuchwert abrufen“ für den Schlüssel „title“ hinzu, danach „Mitteilung anzeigen“ mit diesem Wert.",
    step7:
      "Tippe in YouTube auf Teilen und dann auf betterspotify. Das iPhone muss mit Tailscale verbunden sein.",
  },
});

const STEP_KEYS = ["step1", "step2", "step3", "step4", "step5", "step6", "step7"] as const;

type CopyTarget = "token" | "address";

export function ShortcutSection() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const queryClient = useQueryClient();
  const [name, setName] = useState("iPhone");
  const [createdToken, setCreatedToken] = useState<ApiTokenCreated | null>(null);
  const [copied, setCopied] = useState<CopyTarget | null>(null);
  const [copyFallback, setCopyFallback] = useState<CopyTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ApiToken | null>(null);
  const tokenInput = useRef<HTMLInputElement>(null);
  const addressInput = useRef<HTMLInputElement>(null);

  const shortcutUrl = `${window.location.origin}/api/shortcut/import`;

  const tokens = useQuery({
    queryKey: ["tokens"],
    queryFn: () => api.get<ApiToken[]>("/api/me/tokens"),
  });

  const createToken = useMutation({
    mutationFn: (tokenName: string) => api.post<ApiTokenCreated>("/api/me/tokens", { name: tokenName }),
    onSuccess: (created) => {
      setCreatedToken(created);
      setCopied(null);
      setCopyFallback(null);
      void queryClient.invalidateQueries({ queryKey: ["tokens"] });
    },
  });

  const deleteToken = useMutation({
    mutationFn: (id: number) => api.delete<void>(`/api/me/tokens/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["tokens"] });
    },
  });

  function showCopyFallback(target: CopyTarget) {
    // Clipboard API unavailable (e.g. insecure origin): select the text so Ctrl+C works.
    (target === "token" ? tokenInput : addressInput).current?.select();
    setCopyFallback(target);
  }

  function handleCopy(target: CopyTarget, value: string) {
    setCopied(null);
    setCopyFallback(null);
    try {
      void navigator.clipboard
        .writeText(value)
        .then(() => setCopied(target))
        .catch(() => showCopyFallback(target));
    } catch {
      // navigator.clipboard is undefined on insecure origins: accessing writeText throws synchronously.
      showCopyFallback(target);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    createToken.mutate(trimmed);
  }

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">{t("heading")}</h2>
      <p className="text-sm text-text-muted">{t("intro")}</p>

      <form className="flex max-w-sm items-end gap-2" onSubmit={handleSubmit}>
        <div className="min-w-0 flex-1">
          <label htmlFor="settings-token-name" className="block text-sm font-medium">
            {t("nameLabel")}
          </label>
          <input
            id="settings-token-name"
            className="mt-1 w-full rounded border border-surface-hover bg-surface px-3 py-2"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={50}
            required
          />
        </div>
        <Button type="submit" variant="primary" disabled={createToken.isPending}>
          <Plus size={14} aria-hidden="true" />
          {t("create")}
        </Button>
      </form>
      {createToken.isError && (
        <p className="text-sm text-red-400" role="alert">
          {errorMessage(createToken.error, locale)}
        </p>
      )}

      {createdToken !== null && (
        <div className="rounded-lg border border-surface-hover bg-surface-raised p-4">
          <label htmlFor="settings-token-value" className="block text-sm font-medium">
            {t("tokenLabel")}
          </label>
          <div className="mt-1 flex gap-2">
            <input
              id="settings-token-value"
              ref={tokenInput}
              readOnly
              className="min-w-0 flex-1 rounded border border-surface-hover bg-surface px-3 py-2 font-mono text-sm"
              value={createdToken.token}
              onFocus={(event) => event.target.select()}
            />
            <Button variant="secondary" onClick={() => handleCopy("token", createdToken.token)}>
              <Copy size={14} aria-hidden="true" />
              {t("copy")}
            </Button>
          </div>
          <p className="mt-1 text-sm text-text-muted">{t("tokenOnce")}</p>
          {copied === "token" && (
            <p className="mt-1 text-sm text-green-400" role="status">
              {t("copied")}
            </p>
          )}
          {copyFallback === "token" && (
            <p className="mt-1 text-sm text-text-muted" role="status">
              {t("copyFallback")}
            </p>
          )}
        </div>
      )}

      <div>
        <label htmlFor="settings-shortcut-url" className="block text-sm font-medium">
          {t("addressLabel")}
        </label>
        <div className="mt-1 flex max-w-xl gap-2">
          <input
            id="settings-shortcut-url"
            ref={addressInput}
            readOnly
            className="min-w-0 flex-1 rounded border border-surface-hover bg-surface px-3 py-2 text-sm"
            value={shortcutUrl}
            onFocus={(event) => event.target.select()}
          />
          <Button variant="secondary" onClick={() => handleCopy("address", shortcutUrl)}>
            <Copy size={14} aria-hidden="true" />
            {t("copy")}
          </Button>
        </div>
        {copied === "address" && (
          <p className="mt-1 text-sm text-green-400" role="status">
            {t("copied")}
          </p>
        )}
        {copyFallback === "address" && (
          <p className="mt-1 text-sm text-text-muted" role="status">
            {t("copyFallback")}
          </p>
        )}
      </div>

      {tokens.isPending && <Spinner />}
      {tokens.isError && (
        <p className="text-sm text-red-400">{errorMessage(tokens.error, locale)}</p>
      )}
      {tokens.data && tokens.data.length === 0 && (
        <p className="text-sm text-text-muted">{t("empty")}</p>
      )}
      {deleteToken.isError && (
        <p className="text-sm text-red-400" role="alert">
          {errorMessage(deleteToken.error, locale)}
        </p>
      )}
      <ul className="space-y-2">
        {(tokens.data ?? []).map((token) => (
          <li
            key={token.id}
            className="flex items-center justify-between gap-3 rounded-lg bg-surface-raised px-4 py-3"
          >
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{token.name}</div>
              <div className="text-xs text-text-muted">
                {token.last_used_at
                  ? t("lastUsed", { when: formatRelative(token.last_used_at, locale) })
                  : t("neverUsed")}
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={deleteToken.isPending}
              onClick={() => setDeleteTarget(token)}
            >
              <Trash2 size={14} aria-hidden="true" />
              {t("delete")}
            </Button>
          </li>
        ))}
      </ul>

      <details className="rounded-lg border border-surface-hover bg-surface-raised p-4">
        <summary className="cursor-pointer text-sm font-medium">{t("howTo")}</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-text-muted">
          {STEP_KEYS.map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ol>
      </details>

      <ConfirmDialog
        open={deleteTarget !== null}
        title={t("deleteTitle")}
        message={t("deleteMessage")}
        confirmLabel={t("delete")}
        danger
        onConfirm={() => {
          if (deleteTarget) deleteToken.mutate(deleteTarget.id);
        }}
        onClose={() => setDeleteTarget(null)}
      />
    </section>
  );
}
