import { useLayoutEffect, type RefObject } from "react";
import { useLocation, useNavigationType } from "react-router";

const positions = new Map<string, number>();

/** New pages start at the top, going back returns to where the page was left. The window itself never scrolls, so the
 * browser cannot do this. */
export function useScrollMemory(element: RefObject<HTMLElement | null>): void {
  const { key, pathname } = useLocation();
  const type = useNavigationType();

  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    const wanted = type === "POP" ? (positions.get(key) ?? 0) : 0;
    target.scrollTop = wanted;
    // Lists from the cache are there at once; others may be too short for a moment.
    const frame = requestAnimationFrame(() => {
      if (wanted > 0) target.scrollTop = wanted;
    });
    function remember() {
      if (target) positions.set(key, target.scrollTop);
    }
    target.addEventListener("scroll", remember, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      target.removeEventListener("scroll", remember);
    };
    // The key alone also changes while typing in the search, which must not scroll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, element]);
}
