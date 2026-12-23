import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";

export type MenuItem =
  | {
      label: string;
      icon?: ReactNode;
      onSelect: () => void;
      danger?: boolean;
      disabled?: boolean;
      /** Set on every item of a menu that picks one of several values; true for the current one. */
      checked?: boolean;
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
  /** The edge of the trigger the menu lines up with. */
  align?: "start" | "end";
}

export interface MenuPoint {
  x: number;
  y: number;
}

const EDGE = 8;

interface MenuPopupProps {
  items: MenuItem[];
  header?: ReactNode;
  /** Holds the popup and its trigger; clicks outside of it close the menu. */
  containerRef: RefObject<HTMLElement | null>;
  /** Position of the pointer in the window; without it the menu hangs below the container. */
  point?: MenuPoint;
  align?: "start" | "end";
  onClose: () => void;
}

function MenuPopup({ items, header, containerRef, point, align = "end", onClose }: MenuPopupProps) {
  const [position, setPosition] = useState({ left: EDGE, top: EDGE });
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const previousFocusRef = useRef(document.activeElement);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pointX = point?.x;
  const pointY = point?.y;

  // Fixed to the window, so that no scrolling list cuts the menu off.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const { width, height } = menu.getBoundingClientRect();
    const maxLeft = window.innerWidth - width - EDGE;
    let left = EDGE;
    let top = EDGE;
    if (pointX !== undefined && pointY !== undefined) {
      left = pointX <= maxLeft ? pointX : pointX - width;
      top = pointY;
    } else if (containerRef.current) {
      const anchor = containerRef.current.getBoundingClientRect();
      left = align === "start" ? anchor.left : anchor.right - width;
      top = anchor.bottom + 4;
    }
    setPosition({
      left: Math.max(EDGE, Math.min(left, maxLeft)),
      top: Math.max(EDGE, Math.min(top, window.innerHeight - height - EDGE)),
    });
  }, [containerRef, pointX, pointY, align]);

  useEffect(() => {
    const entries = itemsRef.current.flatMap((item) => ("separator" in item ? [] : [item]));
    const checked = entries.findIndex((item) => item.checked && !item.disabled);
    itemRefs.current[checked >= 0 ? checked : entries.findIndex((item) => !item.disabled)]?.focus();
    function handleScroll(event: Event) {
      if (!menuRef.current?.contains(event.target as Node)) onCloseRef.current();
    }
    function handlePointer(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) onCloseRef.current();
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        if (previousFocusRef.current instanceof HTMLElement) previousFocusRef.current.focus();
      }
    }
    window.addEventListener("scroll", handleScroll, true);
    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("scroll", handleScroll, true);
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [containerRef]);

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
    <>
      <div className="fixed inset-0 z-50 bg-black/55 md:hidden" aria-hidden="true" onClick={onClose} />
      <div
        ref={menuRef}
        role="menu"
        onKeyDown={handleMenuKeyDown}
        style={position}
        className="sheet-in menu fixed z-50 max-h-[85dvh] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-3xl bg-surface-raised p-2 text-left max-md:inset-x-0! max-md:top-auto! max-md:bottom-0 max-md:w-full max-md:max-w-none! max-md:rounded-b-none max-md:bg-surface max-md:px-3 max-md:pt-4 max-md:pb-[calc(1rem+env(safe-area-inset-bottom))]"
      >
        {header !== undefined && (
          <div
            className="px-3 pb-3 md:hidden"
            onClick={(event) => {
              if ((event.target as Element).closest("a")) onClose();
            }}
          >
            {header}
          </div>
        )}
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
              role={item.checked === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={item.checked}
              type="button"
              disabled={item.disabled}
              className={`flex min-h-11 w-full items-center gap-3 rounded-2xl px-3 text-left text-sm font-medium hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 max-md:min-h-12 max-md:text-base ${
                item.danger ? "text-danger" : ""
              }`}
              onClick={() => {
                onClose();
                item.onSelect();
              }}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.checked && <Check size={18} aria-hidden="true" className="ml-auto shrink-0 text-accent" />}
            </button>
          );
        })}
      </div>
    </>
  );
}

/** Popover next to its trigger, on phones a sheet at the bottom edge. */
export function Menu({ trigger, items, header, align }: MenuProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={containerRef} className="relative inline-block">
      {trigger({ onClick: () => setOpen(true), "aria-haspopup": "menu", "aria-expanded": open })}
      {open && (
        <MenuPopup
          items={items}
          header={header}
          containerRef={containerRef}
          align={align}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

export interface ContextMenuProps {
  /** Where the pointer was, in window coordinates; give every opening its own `key`. */
  point: MenuPoint;
  items: MenuItem[];
  header?: ReactNode;
  onClose: () => void;
}

/** Menu of a right-click: opens at the pointer, open as long as it is mounted. */
export function ContextMenu({ point, items, header, onClose }: ContextMenuProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  return createPortal(
    <div ref={containerRef}>
      <MenuPopup items={items} header={header} containerRef={containerRef} point={point} onClose={onClose} />
    </div>,
    document.body,
  );
}
