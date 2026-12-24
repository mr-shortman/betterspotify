import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from "electron";
import { updateItems } from "./menu.js";
import type { Texts } from "./messages.js";

export type PlayerCommand = "toggle" | "next" | "previous";

export interface PlayerState {
  /** null: nothing is loaded. */
  track: { title: string; artist: string } | null;
  isPlaying: boolean;
}

interface Actions {
  open: () => void;
  quit: () => void;
  restart: () => void;
  player: (command: PlayerCommand) => void;
}

const MAX_TITLE = 60;

export function trayTitle(track: { title: string; artist: string }): string {
  const text = `${track.title} – ${track.artist}`;
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1).trimEnd()}…` : text;
}

/** @param update version that is ready, see `updates.ts` */
export function trayTemplate(
  texts: Texts,
  player: PlayerState,
  update: string | null,
  actions: Actions,
): MenuItemConstructorOptions[] {
  const { track, isPlaying } = player;
  const controls: MenuItemConstructorOptions[] = track
    ? [
        // "&" marks a mnemonic in menus.
        { label: trayTitle(track).replaceAll("&", "&&"), enabled: false },
        { label: isPlaying ? texts.pause : texts.play, click: () => actions.player("toggle") },
        { label: texts.next, click: () => actions.player("next") },
        { label: texts.previous, click: () => actions.player("previous") },
        { type: "separator" },
      ]
    : [];
  return [
    ...controls,
    { label: texts.open, click: actions.open },
    ...updateItems(texts, update, actions.restart),
    { label: texts.quit, click: actions.quit },
  ];
}

export class AppTray {
  private readonly tray: Tray;

  constructor(
    iconPath: string,
    private readonly actions: Actions,
  ) {
    this.tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 64, height: 64 }));
    this.tray.on("click", actions.open);
  }

  update(texts: Texts, player: PlayerState, update: string | null): void {
    this.tray.setToolTip(player.track ? trayTitle(player.track) : "Homejam");
    // Linux only takes over changes with a new menu.
    this.tray.setContextMenu(Menu.buildFromTemplate(trayTemplate(texts, player, update, this.actions)));
  }
}
