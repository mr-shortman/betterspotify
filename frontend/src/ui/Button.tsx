import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "tonal";
export type ButtonSize = "sm" | "md" | "lg";

const variantClasses: Record<ButtonVariant, string> = {
  primary: "bg-accent text-on-accent font-semibold hover:brightness-110",
  secondary: "bg-surface-raised text-text hover:bg-surface-hover [.card_&]:bg-surface-hover [.card_&]:hover:brightness-110",
  ghost: "bg-transparent text-text hover:bg-surface-raised",
  danger: "bg-danger text-on-danger font-semibold hover:brightness-110",
  tonal: "tonal text-text",
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: "min-h-9 px-3.5 text-sm",
  md: "min-h-11 px-4.5 text-sm",
  lg: "min-h-12 px-5.5 text-base",
};

/** Round buttons keep a touch target of 44 px; `sm` is for places next to other targets, like lists. */
const iconSizeClasses: Record<ButtonSize, string> = {
  sm: "size-9 pointer-coarse:size-11",
  md: "size-11",
  lg: "size-12",
};

const baseClasses =
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-full transition disabled:cursor-not-allowed disabled:opacity-45";

interface BaseButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const Button = forwardRef<HTMLButtonElement, BaseButtonProps>(function Button(
  { variant = "secondary", size = "md", className = "", type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={`${baseClasses} font-medium ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...props}
    />
  );
});

interface IconButtonProps extends Omit<BaseButtonProps, "aria-label" | "title"> {
  label: string;
  children: ReactNode;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, variant = "ghost", size = "md", className = "", type = "button", children, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={`${baseClasses} ${variantClasses[variant]} ${iconSizeClasses[size]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
});
