import { useRef, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Link } from "react-router";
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
  /** Where all entries of this row are. */
  all?: { to: string; label: string };
}

/** Home row: heading plus a horizontally scrolling, snapping card strip; scroll buttons on desktop only. */
export function Row({ title, children, all }: RowProps) {
  const t = useT(messages);
  const scrollRef = useRef<HTMLDivElement>(null);

  function scroll(direction: 1 | -1) {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollBy({ left: direction * element.clientWidth * 0.8, behavior: "smooth" });
  }

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="min-w-0 flex-1 truncate">{title}</h2>
        {all && (
          <Link to={all.to} className="rounded-full px-2 py-2 text-sm text-text-muted hover:text-text">
            {all.label}
          </Link>
        )}
        <div className="hidden gap-1 md:flex">
          <IconButton label={t("scrollBack")} size="sm" onClick={() => scroll(-1)}>
            <ChevronLeft size={16} aria-hidden="true" />
          </IconButton>
          <IconButton label={t("scrollForward")} size="sm" onClick={() => scroll(1)}>
            <ChevronRight size={16} aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      <div ref={scrollRef} className="no-scrollbar -mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 md:-mx-6 md:scroll-px-6 md:gap-4 md:px-6">
        {children}
      </div>
    </section>
  );
}