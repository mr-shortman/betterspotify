/** The mark "Play-b": a stem and a play triangle that read as a "b". Takes the current text color. */
export function Logo({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} fill="currentColor" stroke="currentColor" aria-hidden="true">
      <rect x="11" y="7" width="11" height="49" rx="5.5" stroke="none" />
      <path d="M31.5 28.5 50.5 40 31.5 51.5z" strokeWidth="9" strokeLinejoin="round" />
    </svg>
  );
}
