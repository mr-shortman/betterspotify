/** Token and compose file of a program that runs elsewhere, shown once after it was added. */
import { useRef, useState } from "react";
import { Copy } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { Button } from "../ui/Button";

const messages = defineMessages({
  en: {
    token: "Token",
    tokenOnce: "Copy it now. It is not shown again.",
    copy: "Copy",
    copied: "Copied.",
    copyFallback: "Press Ctrl+C to copy",
  },
  de: {
    token: "Token",
    tokenOnce: "Kopiere ihn jetzt. Er wird nicht noch einmal angezeigt.",
    copy: "Kopieren",
    copied: "Kopiert.",
    copyFallback: "Strg+C zum Kopieren drücken",
  },
});

interface SetupFileProps {
  /** Start of the ids of the fields. */
  id: string;
  token: string;
  steps: string[];
  fileName: string;
  content: string;
}

export function SetupFile({ id, token, steps, fileName, content }: SetupFileProps) {
  const t = useT(messages);
  const [copied, setCopied] = useState(false);
  const [fallback, setFallback] = useState(false);
  const tokenInput = useRef<HTMLInputElement>(null);
  const contentInput = useRef<HTMLTextAreaElement>(null);

  function handleCopy(target: "token" | "content") {
    setCopied(false);
    setFallback(false);
    const showFallback = () => {
      // Clipboard API unavailable (e.g. insecure origin): select the text so Ctrl+C works.
      (target === "token" ? tokenInput : contentInput).current?.select();
      setFallback(true);
    };
    try {
      void navigator.clipboard
        .writeText(target === "token" ? token : content)
        .then(() => setCopied(true))
        .catch(showFallback);
    } catch {
      // navigator.clipboard is undefined on insecure origins: accessing writeText throws synchronously.
      showFallback();
    }
  }

  return (
    <div className="space-y-3 card">
      <div>
        <label htmlFor={`${id}-token`} className="block text-sm font-medium">
          {t("token")}
        </label>
        <div className="mt-1 flex gap-2">
          <input
            id={`${id}-token`}
            ref={tokenInput}
            readOnly
            className="field min-w-0 flex-1 font-mono"
            value={token}
            onFocus={(event) => event.target.select()}
          />
          <Button variant="secondary" onClick={() => handleCopy("token")}>
            <Copy size={14} aria-hidden="true" />
            {t("copy")}
          </Button>
        </div>
        <p className="mt-1 text-sm text-text-muted">{t("tokenOnce")}</p>
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-text-muted">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <div>
        <div className="flex items-end justify-between gap-2">
          <label htmlFor={`${id}-file`} className="block text-sm font-medium">
            {fileName}
          </label>
          <Button size="sm" variant="secondary" onClick={() => handleCopy("content")}>
            <Copy size={14} aria-hidden="true" />
            {t("copy")}
          </Button>
        </div>
        <textarea
          id={`${id}-file`}
          ref={contentInput}
          readOnly
          rows={content.split("\n").length}
          className="field mt-1.5 resize-none overflow-x-auto whitespace-pre font-mono text-xs"
          value={content}
        />
      </div>
      {copied && (
        <p className="text-sm text-accent" role="status">
          {t("copied")}
        </p>
      )}
      {fallback && (
        <p className="text-sm text-text-muted" role="status">
          {t("copyFallback")}
        </p>
      )}
    </div>
  );
}
