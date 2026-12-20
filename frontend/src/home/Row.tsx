import { useRef, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { IconButton } from "../ui/Button";

const messages = defineMessages({
  en: {
    scrollBack: "Scroll back",
    scrollForward: "Scroll forward",
  },
  de: {
    scrollBack: "Zurück scrollen",
    scrollForward: "Vorwärts scrollen",
  },
});

interface RowProps {
  title: string;
  children: ReactNode;
}

/** Home row: heading plus a horizontally scrolling, snapping card strip; scroll buttons on desktop only. */
export function Row({ title, children }: RowProps) {
  const t = useT(messages);
  const scrollRef = useRef<HTMLDivElement>(null);

  function scroll(direction: 1 | -1) {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollBy({ left: direction * element.clientWidth * 0.8, behavior: "smooth" });
  }

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xl font-bold">{title}</h2>
        <div className="hidden gap-1 md:flex">
          <IconButton label={t("scrollBack")} size="sm" onClick={() => scroll(-1)}>
            <ChevronLeft size={16} aria-hidden="true" />
          </IconButton>
          <IconButton label={t("scrollForward")} size="sm" onClick={() => scroll(1)}>
            <ChevronRight size={16} aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      <div ref={scrollRef} className="flex snap-x gap-3 overflow-x-auto pb-1">
        {children}
      </div>
    </section>
  );
}