/** The radios among the playlists: a line in the sidebar and a card in the library. */
import { useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { EyeOff, Play, Radio as RadioIcon } from "lucide-react";
import { NavLink } from "react-router";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { useConnection } from "../lib/connection";
import type { Radio, RadioRef } from "../lib/types";
import { usePlayer } from "../player/store";
import { Cover } from "../tracks/Cover";
import { coverId } from "../tracks/coverId";
import { CoverLink } from "../ui/CoverCard";
import { ContextMenu, type MenuItem, type MenuPoint } from "../ui/Menu";
import { useToast } from "../ui/Toast";
import { resumeRadio, useHideRadio } from "./actions";

const messages = defineMessages({
  en: {
    name: "Radio: {title}",
    subtitle: "Radio · {artist}",
    play: "Play",
    hide: "Hide",
    hidden: "The radio is hidden until you start it again.",
  },
  de: {
    name: "Radio: {title}",
    subtitle: "Radio · {artist}",
    play: "Abspielen",
    hide: "Ausblenden",
    hidden: "Das Radio ist ausgeblendet, bis du es neu startest.",
  },
});

/** The cover of the song it began with; the mark tells it from a playlist. */
export function RadioCover({ radio, small = false }: { radio: Pick<RadioRef, "seed">; small?: boolean }) {
  return (
    <span className={`relative block ${small ? "size-9 shrink-0" : "h-full w-full"}`}>
      <Cover
        id={coverId(radio.seed)}
        size={small ? 120 : 600}
        className={`h-full w-full ${small ? "rounded-lg" : "rounded-none"}`}
      />
      <span
        aria-hidden="true"
        className={`absolute flex items-center justify-center rounded-full bg-accent text-on-accent ${
          small ? "-right-1 -bottom-1 size-4.5" : "top-2 left-2 size-9"
        }`}
      >
        <RadioIcon size={small ? 11 : 20} />
      </span>
    </span>
  );
}

/** The right-click menu; on a phone the page of the radio has the same button. */
function useRadioMenu(radio: RadioRef): { onContextMenu: (event: ReactMouseEvent) => void; menu: ReactNode } {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const toast = useToast((state) => state.show);
  const queryClient = useQueryClient();
  const online = useConnection((state) => state.online);
  const party = usePlayer((state) => state.role === "party");
  const hide = useHideRadio();
  const [point, setPoint] = useState<(MenuPoint & { seq: number }) | null>(null);

  async function play() {
    try {
      const id = radio.seed_track_id;
      const queryFn = () => api.get<Radio>(`/api/radios/${id}`);
      resumeRadio(await queryClient.fetchQuery({ queryKey: ["radio", id], queryFn }));
    } catch (error) {
      toast(errorMessage(error, locale));
    }
  }

  const items: MenuItem[] = [
    ...(party
      ? []
      : [
          {
            label: t("play"),
            icon: <Play size={16} aria-hidden="true" />,
            onSelect: () => void play(),
            disabled: !online,
          },
        ]),
    {
      label: t("hide"),
      icon: <EyeOff size={16} aria-hidden="true" />,
      onSelect: () => hide.mutate({ id: radio.seed_track_id, hidden: true }, { onSuccess: () => toast(t("hidden")) }),
      disabled: !online,
    },
  ];
  return {
    onContextMenu: (event) => {
      event.preventDefault();
      const { clientX: x, clientY: y } = event;
      setPoint((before) => ({ x, y, seq: (before?.seq ?? 0) + 1 }));
    },
    menu: point && (
      <ContextMenu
        key={point.seq}
        point={point}
        items={items}
        header={
          <div className="flex items-center gap-3">
            <RadioCover radio={radio} small />
            <div className="min-w-0 truncate font-semibold">{t("name", { title: radio.seed.title })}</div>
          </div>
        }
        onClose={() => setPoint(null)}
      />
    ),
  };
}

export function RadioCard({ radio }: { radio: RadioRef }) {
  const t = useT(messages);
  const { onContextMenu, menu } = useRadioMenu(radio);
  return (
    <>
      <CoverLink
        to={`/radio/${radio.seed_track_id}`}
        cover={<RadioCover radio={radio} />}
        title={radio.seed.title}
        subtitle={t("subtitle", { artist: radio.seed.artist.name })}
        onContextMenu={onContextMenu}
      />
      {menu}
    </>
  );
}

interface RadioLineProps {
  radio: RadioRef;
  /** Of the lines of the sidebar. */
  className: (state: { isActive: boolean }) => string;
}

export function RadioLine({ radio, className }: RadioLineProps) {
  const t = useT(messages);
  const { onContextMenu, menu } = useRadioMenu(radio);
  const name = t("name", { title: radio.seed.title });
  return (
    <li>
      <NavLink
        to={`/radio/${radio.seed_track_id}`}
        className={className}
        title={name}
        aria-label={name}
        onContextMenu={onContextMenu}
      >
        <RadioCover radio={radio} small />
        <span className="min-w-0 flex-1 truncate max-lg:sr-only">{radio.seed.title}</span>
      </NavLink>
      {menu}
    </li>
  );
}
