/** The mark: the jam jar with headphones of the app icon in one color, the note cut out of the jam. Takes the current text color. */
export function Logo({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} fill="currentColor" aria-hidden="true">
      <path d="M12.5 36V28.5a19.5 19.5 0 0 1 39 0V36" fill="none" stroke="currentColor" strokeWidth="4.2" strokeLinecap="round" />
      <path d="M11.5 31A4.5 4.5 0 0 1 16 35.5V43a4.5 4.5 0 0 1-9 0V35.5A4.5 4.5 0 0 1 11.5 31zM52.5 31A4.5 4.5 0 0 1 57 35.5V43a4.5 4.5 0 0 1-9 0V35.5A4.5 4.5 0 0 1 52.5 31zM24.4 17.2H39.6A2.4 2.4 0 0 1 42 19.6V21.4A2.4 2.4 0 0 1 39.6 23.8H24.4A2.4 2.4 0 0 1 22 21.4V19.6A2.4 2.4 0 0 1 24.4 17.2z" />
      <path
        fillRule="evenodd"
        d="M26 22H38A7.5 7.5 0 0 1 45.5 29.5V47.5A7.5 7.5 0 0 1 38 55H26A7.5 7.5 0 0 1 18.5 47.5V29.5A7.5 7.5 0 0 1 26 22zM21.5 27.5V31.5q2.6-2.6 5.25 0t5.25 0 5.25 0 5.25 0V27.5A1.5 1.5 0 0 0 41 26H23A1.5 1.5 0 0 0 21.5 27.5zM30.5 34.95a1.4 1.4 0 0 1 2.8 0V47.55A4.9 4.9 0 1 1 30.5 43.12zM34.52 34.42A.88.88 0 0 1 35.47 33.55A7.7 7.7 0 0 1 42.05 40.13A.88.88 0 0 1 41.17 41.08H35.4A.88.88 0 0 1 34.52 40.2z"
      />
    </svg>
  );
}

/** Only the note of the mark, for the sidebar: at that size the jar around it is too busy. */
export function LogoNote({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} fill="currentColor" aria-hidden="true">
      <path d="M26 9a4 4 0 0 1 8 0V45A14 14 0 1 1 26 32.35z" />
      <path d="M37.5 7.5A2.5 2.5 0 0 1 40.2 5A22 22 0 0 1 59 23.8A2.5 2.5 0 0 1 56.5 26.5H40A2.5 2.5 0 0 1 37.5 24z" />
    </svg>
  );
}
