/** Dark strip behind the iOS status bar, so white status text stays readable in both themes (SPEC §6.1, task 066). */
export function StatusBarInset() {
  return <div aria-hidden="true" className="h-[env(safe-area-inset-top)] shrink-0 bg-[#121212]" />;
}
