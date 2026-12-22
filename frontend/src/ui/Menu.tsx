import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

export type MenuItem =
  | {
      label: string;
      icon?: ReactNode;
      onSelect: () => void;
      danger?: boolean;
      disabled?: boolean;
    }
  | { separator: true };

export interface MenuTriggerProps {
  onClick: () => void;
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
}

export interface MenuProps {
  trigger: (props: MenuTriggerProps) => ReactNode;
  items: MenuItem[];
  /** What the menu is about; shown on phones, where the sheet covers the trigger. */
  header?: ReactNode;
}

const EDGE = 8;

/** Popover next to its trigger, on phones a sheet at the bottom edge (SPEC §6.1). */
export function Menu({ trigger, items, header }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: EDGE, top: EDGE });
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const triggerFocusRef = useRef<HTMLElement | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // Fixed to the window, so that no scrolling list cuts the menu off.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const container = containerRef.current;
    if (!open || !menu || !container) return;
    const anchor = container.getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    const left = Math.max(EDGE, Math.min(anchor.right - width, window.innerWidth - width - EDGE));
    const top = Math.max(EDGE, Math.min(anchor.bottom + 4, window.innerHeight - height - EDGE));
    setPosition({ left, top });
    function handleScroll(event: Event) {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false);
    }
    window.addEventListener("scroll", handleScroll, true);
    return () => window.removeEventListener("scroll", handleScroll, true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const currentItems = itemsRef.current;
    let position = 0;
    for (const item of currentItems) {
      if ("separator" in item) continue;
      const currentPosition = position;
      position += 1;
      if (!item.disabled) {
        itemRefs.current[currentPosition]?.focus();
        break;
      }
    }
    function handlePointer(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerFocusRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  function openMenu() {
    triggerFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
  }

  function close() {
    setOpen(false);
  }

  function focusEnabled(direction: 1 | -1) {
    let position = 0;
    const enabled: number[] = [];
    for (const item of items) {
      if ("separator" in item) continue;
      if (!item.disabled) enabled.push(position);
      position += 1;
    }
    if (enabled.length === 0) return;
    const currentIndex = enabled.findIndex((index) => itemRefs.current[index] === document.activeElement);
    const nextPosition =
      currentIndex === -1
        ? direction === 1
          ? 0
          : enabled.length - 1
        : (currentIndex + direction + enabled.length) % enabled.length;
    const nextIndex = enabled[nextPosition];
    if (nextIndex !== undefined) itemRefs.current[nextIndex]?.focus();
  }

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusEnabled(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusEnabled(-1);
    }
  }

  let itemIndex = -1;
  return (
    <div ref={containerRef} className="relative inline-block">
      {trigger({ onClick: openMenu, "aria-haspopup": "menu", "aria-expanded": open })}
      {open && (
        <>
          <div className="fixed inset-0 z-50 bg-black/55 md:hidden" aria-hidden="true" onClick={close} />
          <div
            ref={menuRef}
            role="menu"
            onKeyDown={handleMenuKeyDown}
            style={position}
            className="sheet-in fixed z-50 max-h-[85dvh] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-3xl bg-surface-raised p-2 text-left shadow-float max-md:inset-x-0! max-md:top-auto! max-md:bottom-0 max-md:w-full max-md:max-w-none! max-md:rounded-b-none max-md:bg-surface max-md:px-3 max-md:pt-4 max-md:pb-[calc(1rem+env(safe-area-inset-bottom))]"
          >
          {header !== undefined && <div className="px-3 pb-3 md:hidden">{header}</div>}
          {items.map((item, index) => {
            if ("separator" in item) {
              return <div key={`separator-${index}`} role="separator" className="mx-3 my-1.5 h-px bg-surface-hover" />;
            }
            itemIndex += 1;
            const position = itemIndex;
            return (
              <button
                key={`item-${index}`}
                ref={(node) => {
                  itemRefs.current[position] = node;
                }}
                role="menuitem"
                type="button"
                disabled={item.disabled}
                className={`flex min-h-11 w-full items-center gap-3 rounded-2xl px-3 text-left text-sm font-medium hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 max-md:min-h-12 max-md:text-base ${
                  item.danger ? "text-danger" : ""
                }`}
                onClick={() => {
                  close();
                  item.onSelect();
                }}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
          </div>
        </>
      )}
    </div>
  );
}
