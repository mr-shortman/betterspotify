/** Head of a playlist, album or artist: cover on a colored ground, below it the row of actions (SPEC §6.1). */
import type { ReactNode } from "react";

interface DetailHeaderProps {
  /** Fills its box: `h-full w-full`. */
  cover: ReactNode;
  kind: ReactNode;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  round?: boolean;
}

export function DetailHeader({ cover, kind, title, children, actions, round = false }: DetailHeaderProps) {
  return (
    <header>
      <div className="hero flex flex-col items-center gap-4 rounded-3xl p-5 text-center md:flex-row md:items-end md:gap-6 md:p-6 md:text-left">
        <div
          className={`aspect-square w-52 shrink-0 overflow-hidden shadow-float md:w-48 ${round ? "rounded-full" : "rounded-2xl"}`}
        >
          {cover}
        </div>
        <div className="w-full min-w-0 space-y-1.5 md:flex-1">
          <p className="text-text-muted">{kind}</p>
          <h1 className="wrap-anywhere">{title}</h1>
          <div className="text-text-muted">{children}</div>
        </div>
      </div>
      {actions && <div className="mt-4 flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
