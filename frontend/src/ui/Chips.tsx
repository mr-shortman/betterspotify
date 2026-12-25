/** Row of pills that choose one value; scrolls sideways on phones instead of wrapping. */
import type { ReactNode } from "react";

interface ChipsProps<T extends string> {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; icon?: ReactNode }>;
  onChange: (value: T) => void;
  disabled?: boolean;
}

export const chipRowClass = "no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 py-0.5 md:mx-0 md:flex-wrap md:px-0";

export function Chips<T extends string>({ label, value, options, onChange, disabled }: ChipsProps<T>) {
  return (
    <div role="group" aria-label={label} className={chipRowClass}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="chip"
          aria-pressed={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}
