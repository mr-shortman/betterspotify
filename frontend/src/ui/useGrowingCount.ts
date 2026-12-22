import { useEffect, useRef, useState, type RefObject } from "react";

/** How many rows of a very long list to show: more of them whenever the element behind the last row comes near. */
export function useGrowingCount(total: number, step = 100): [count: number, end: RefObject<HTMLDivElement | null>] {
  const [count, setCount] = useState(step);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = end.current;
    if (!node || count >= total) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setCount((current) => current + step);
      },
      // The page scrolls inside of <main>; without it as the root the margin would do nothing.
      { root: node.closest("main"), rootMargin: "1000px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [count, total, step]);

  return [Math.min(count, total), end];
}
