import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { defineMessages, useT } from "../i18n";
import { IconButton } from "./Button";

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
  /** The row belongs to a section with a heading of its own. */
  sub?: boolean;
}

/** Size of a card in a row. */
export const rowCardClass = "w-36.5 shrink-0 snap-start md:w-38";

/** Heading plus a horizontally scrolling, snapping card strip; scroll buttons in wide windows when not all cards fit. */
export function Row({ title, children, all, sub = false }: RowProps) {
  const t = useT(messages);
  const Heading = sub ? "h3" : "h2";
  const scrollRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => setOverflows(element.scrollWidth > element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [children]);

  function scroll(direction: 1 | -1) {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollBy({ left: direction * element.clientWidth * 0.8, behavior: "smooth" });
  }

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Heading className="section min-w-0 flex-1 truncate">{title}</Heading>
        {all && (
          <Link to={all.to} className="rounded-full px-2 py-2 text-sm text-text-muted hover:text-text">
            {all.label}
          </Link>
        )}
        {overflows && (
          <div className="hidden gap-1 md:flex">
            <IconButton label={t("scrollBack")} size="sm" onClick={() => scroll(-1)}>
              <ChevronLeft size={16} aria-hidden="true" />
            </IconButton>
            <IconButton label={t("scrollForward")} size="sm" onClick={() => scroll(1)}>
              <ChevronRight size={16} aria-hidden="true" />
            </IconButton>
          </div>
        )}
      </div>
      <div ref={scrollRef} className="no-scrollbar -mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 md:-mx-6 md:scroll-px-6 md:gap-4 md:px-6">
        {children}
      </div>
    </section>
  );
}