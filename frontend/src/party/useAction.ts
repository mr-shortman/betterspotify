import { useState } from "react";
import { useLocale } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { useToast } from "../ui/Toast";

/** Runs one request at a time and says what went wrong. */
export function useAction(): { pending: boolean; run: (action: () => Promise<unknown>) => Promise<boolean> } {
  const [pending, setPending] = useState(false);
  const locale = useLocale((state) => state.locale);
  const showToast = useToast((state) => state.show);

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    if (pending) return false;
    setPending(true);
    try {
      await action();
      return true;
    } catch (error) {
      showToast(errorMessage(error, locale));
      return false;
    } finally {
      setPending(false);
    }
  }

  return { pending, run };
}
