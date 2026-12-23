/** Cover with two lines below: the one card for tracks, albums, playlists and artists. */
import type { MouseEventHandler, ReactNode } from "react";
import { Play } from "lucide-react";
import { Link } from "react-router";

interface CoverCardProps {
  /** Fills its box: `h-full w-full`. */
  cover: ReactNode;
  title: string;
  /** May contain links of its own (with `relative`), the rest of the card belongs to the cover. */
  subtitle: ReactNode;
  round?: boolean;
  className?: string;
}

type CardContentProps = Pick<CoverCardProps, "cover" | "title" | "round"> & { playable: boolean };

function CardContent({ cover, title, round = false, playable }: CardContentProps) {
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
    </>
  );
}

const cardClass = "relative w-full min-w-0";
const actionClass = "group stretched block w-full";
const subtitleClass = "truncate text-sm text-text-muted";

interface CoverLinkProps extends CoverCardProps {
  to: string;
  onContextMenu?: MouseEventHandler;
}

export function CoverLink({ to, subtitle, className = "", onContextMenu, ...content }: CoverLinkProps) {
  return (
    <div
      className={`${cardClass} ${content.round ? "text-center" : "text-left"} ${className}`}
      onContextMenu={onContextMenu}
    >
      <Link to={to} className={actionClass}>
        <CardContent {...content} playable={false} />
      </Link>
      <div className={subtitleClass}>{subtitle}</div>
    </div>
  );
}

export function CoverButton({ onClick, subtitle, className = "", ...content }: CoverCardProps & { onClick: () => void }) {
  return (
    <div className={`${cardClass} text-left ${className}`}>
      <button type="button" onClick={onClick} className={`${actionClass} text-left`}>
        <CardContent {...content} playable />
      </button>
      <div className={subtitleClass}>{subtitle}</div>
    </div>
  );
}
