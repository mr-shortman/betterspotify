/** Cover with two lines below: the one card for tracks, albums, playlists and artists (SPEC §6.1). */
import type { ReactNode } from "react";
import { Play } from "lucide-react";
import { Link } from "react-router";

interface CoverCardProps {
  /** Fills its box: `h-full w-full`. */
  cover: ReactNode;
  title: string;
  subtitle: ReactNode;
  round?: boolean;
  className?: string;
}

function CardContent({ cover, title, subtitle, round = false, playable }: CoverCardProps & { playable: boolean }) {
  return (
    <>
      <span
        className={`relative block aspect-square w-full overflow-hidden ${round ? "rounded-full" : "rounded-2xl"}`}
      >
        {cover}
        {playable && (
          <span
            aria-hidden="true"
            className="absolute right-2 bottom-2 flex size-11 translate-y-1.5 items-center justify-center rounded-full bg-accent text-on-accent opacity-0 shadow-float transition group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100 pointer-coarse:hidden"
          >
            <Play size={20} fill="currentColor" />
          </span>
        )}
      </span>
      <span className="mt-2 block truncate font-semibold">{title}</span>
      <span className="block truncate text-sm text-text-muted">{subtitle}</span>
    </>
  );
}

const cardClass = "group block w-full min-w-0 rounded-2xl";

export function CoverLink({ to, className = "", ...content }: CoverCardProps & { to: string }) {
  return (
    <Link to={to} className={`${cardClass} ${content.round ? "text-center" : "text-left"} ${className}`}>
      <CardContent {...content} playable={false} />
    </Link>
  );
}

export function CoverButton({ onClick, className = "", ...content }: CoverCardProps & { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`${cardClass} text-left ${className}`}>
      <CardContent {...content} playable />
    </button>
  );
}
