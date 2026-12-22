/** "Next up" and "Devices": a column next to the content, on phones a sheet from the bottom edge. */
import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { IconButton } from "../ui/Button";
import { overlayOpen } from "../ui/overlay";
import { PartyPanel } from "../party/PartyPanel";
import { DevicesPanel } from "./DevicesPanel";
import { usePanels, type PanelName } from "./panelStore";
import { QueuePanel } from "./QueuePanel";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: { queue: "Queue", nextUp: "Next up", devices: "Devices", party: "Party", close: "Close panel" },
  de: { queue: "Warteschlange", nextUp: "Als Nächstes", devices: "Geräte", party: "Party", close: "Bereich schließen" },
});

export function SidePanel() {
  const panel = usePanels((state) => state.panel);
  return panel === null ? null : <OpenPanel panel={panel} />;
}

function OpenPanel({ panel }: { panel: PanelName }) {
  const t = useT(messages);
  const setPanel = usePanels((state) => state.setPanel);
  const fullOpen = usePanels((state) => state.fullOpen);
  // In a party its speakers take the place of the devices.
  const party = usePlayer((state) => state.role === "party");
  const element = useRef<HTMLElement>(null);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.current?.focus({ preventScroll: true });
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || overlayOpen()) return;
      event.stopImmediatePropagation();
      setPanel(null);
    }
    // In the capture phase, so that Escape does not close the full-screen player as well.
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      previousFocus?.focus({ preventScroll: true });
    };
  }, [setPanel]);

  const tabs: ReadonlyArray<[PanelName, string]> = [
    ["queue", t("nextUp")],
    ["devices", party ? t("party") : t("devices")],
  ];

  return (
    <>
      <div
        className={`fixed inset-0 z-50 bg-black/55 ${fullOpen ? "" : "md:hidden"}`}
        aria-hidden="true"
        onClick={() => setPanel(null)}
      />
      <aside
        ref={element}
        aria-label={panel === "queue" ? t("queue") : party ? t("party") : t("devices")}
        tabIndex={-1}
        className={`sheet-in fixed inset-x-0 bottom-0 z-50 flex max-h-[82dvh] flex-col rounded-t-3xl bg-surface outline-none ${
          fullOpen
            ? "md:inset-x-auto md:inset-y-3 md:right-3 md:max-h-none md:w-96 md:rounded-3xl"
            : "md:static md:z-auto md:max-h-none md:w-72 md:shrink-0 md:rounded-3xl lg:w-80"
        }`}
      >
        <div className="flex items-center gap-1 p-3 pb-2">
          <div className="flex flex-1 gap-0.5 rounded-full bg-surface-raised p-1">
            {tabs.map(([name, label]) => (
              <button
                key={name}
                type="button"
                aria-pressed={panel === name}
                className={`h-9 flex-1 rounded-full px-2 text-sm font-medium whitespace-nowrap ${
                  panel === name ? "bg-surface text-text" : "text-text-muted hover:text-text"
                }`}
                onClick={() => setPanel(name)}
              >
                {label}
              </button>
            ))}
          </div>
          <IconButton label={t("close")} onClick={() => setPanel(null)}>
            <X size={20} aria-hidden="true" />
          </IconButton>
        </div>
        <div
          className={`min-h-0 flex-1 overflow-y-auto px-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))] ${fullOpen ? "" : "md:pb-28"}`}
        >
          {panel === "queue" ? <QueuePanel /> : party ? <PartyPanel /> : <DevicesPanel />}
        </div>
      </aside>
    </>
  );
}
