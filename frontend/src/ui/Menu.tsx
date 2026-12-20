import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Button, type ButtonVariant } from "./Button";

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
}

export function Menu({ trigger, items }: MenuProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const triggerFocusRef = useRef<HTMLElement | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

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
        <div
          ref={menuRef}
          role="menu"
          onKeyDown={handleMenuKeyDown}
          className="absolute right-0 z-50 mt-1 min-w-44 rounded-md border border-surface-hover bg-surface-raised py-1 shadow-lg"
        >
          {items.map((item, index) => {
            if ("separator" in item) {
              return <div key={`separator-${index}`} role="separator" className="my-1 h-px bg-surface-hover" />;
            }
            itemIndex += 1;
            const position = itemIndex;
            const variant: ButtonVariant = item.danger ? "danger" : "ghost";
            return (
              <Button
                key={`item-${index}`}
                ref={(node) => {
                  itemRefs.current[position] = node;
                }}
                role="menuitem"
                variant={variant}
                size="sm"
                disabled={item.disabled}
                className="w-full justify-start rounded-none"
                onClick={() => {
                  close();
                  item.onSelect();
                }}
              >
                {item.icon}
                <span>{item.label}</span>
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}
