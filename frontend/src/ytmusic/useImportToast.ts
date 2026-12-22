import { useT } from "../i18n";
import type { JobDetail } from "../lib/types";
import { useToast } from "../ui/Toast";
import { messages } from "./messages";

/** Tells how many tracks of an album or artist import are downloaded now. */
export function useImportToast(): (job: JobDetail) => void {
  const t = useT(messages);
  const show = useToast((state) => state.show);
  return (job) => {
    const count = job.items.filter((item) => item.status === "queued").length;
    show(count > 0 ? t("importStarted", { count }) : t("nothingNew"));
  };
}
