import { Menu, type MenuItemConstructorOptions, type WebContents } from "electron";
import type { Texts } from "./messages.js";

function editItems(texts: Texts): MenuItemConstructorOptions[] {
  return [
    { role: "undo", label: texts.undo },
    { role: "redo", label: texts.redo },
    { type: "separator" },
    { role: "cut", label: texts.cut },
    { role: "copy", label: texts.copy },
    { role: "paste", label: texts.paste },
    { role: "selectAll", label: texts.selectAll },
  ];
}

export function updateItems(texts: Texts, version: string | null, restart: () => void): MenuItemConstructorOptions[] {
  return version === null ? [] : [{ label: texts.restartToUpdate.replace("{version}", version), click: restart }];
}

/** Hidden until Alt is pressed; it mainly carries the keyboard shortcuts. */
export function setAppMenu(
  texts: Texts,
  update: string | null,
  actions: { changeServer: () => void; restart: () => void },
): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Homejam",
        submenu: [
          { label: texts.changeServer, click: actions.changeServer },
          { type: "separator" },
          ...updateItems(texts, update, actions.restart),
          { role: "close", label: texts.closeWindow },
          { role: "quit", label: texts.quit, accelerator: "Ctrl+Q" },
        ],
      },
      { label: texts.edit, submenu: editItems(texts) },
      {
        label: texts.view,
        submenu: [
          { role: "reload", label: texts.reload },
          { type: "separator" },
          { role: "zoomIn", label: texts.zoomIn },
          { role: "zoomOut", label: texts.zoomOut },
          { role: "resetZoom", label: texts.zoomReset },
          { type: "separator" },
          { role: "togglefullscreen", label: texts.fullscreen },
          { role: "toggleDevTools", label: texts.devTools },
        ],
      },
    ]),
  );
}

/** Electron has no context menu of its own; without it links cannot be pasted with the mouse. */
export function addTextFieldMenu(contents: WebContents, texts: () => Texts): void {
  contents.on("context-menu", (_event, params) => {
    if (params.isEditable) Menu.buildFromTemplate(editItems(texts())).popup();
  });
}
