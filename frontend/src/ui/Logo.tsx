/** The mark: an eighth note made of a circle, a stem and a quarter circle as its flag. Takes the current text color. */
export function Logo({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} fill="currentColor" aria-hidden="true">
      <path d="M26 9a4 4 0 0 1 8 0V45A14 14 0 1 1 26 32.35z" />
      <path d="M37.5 7.5A2.5 2.5 0 0 1 40.2 5A22 22 0 0 1 59 23.8A2.5 2.5 0 0 1 56.5 26.5H40A2.5 2.5 0 0 1 37.5 24z" />
    </svg>
  );
}
