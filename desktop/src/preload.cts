import { contextBridge, ipcRenderer } from "electron";

declare const location: { protocol: string };

if (location.protocol === "file:") {
  // pages/setup.html
  contextBridge.exposeInMainWorld("setup", {
    load: () => ipcRenderer.invoke("setup:load"),
    connect: (address: string) => ipcRenderer.invoke("setup:connect", address),
  });
} else {
  // The web app; types in frontend/src/desktop/shell.ts. The server may be older or newer than the shell, so only add
  // to this object.
  contextBridge.exposeInMainWorld("homejamDesktop", {
    getAutostart: () => ipcRenderer.invoke("desktop:get-autostart"),
    setAutostart: (enabled: boolean) => ipcRenderer.invoke("desktop:set-autostart", enabled),
    changeServer: () => ipcRenderer.send("desktop:change-server"),
    canChooseFolder: true,
    getVersion: () => ipcRenderer.invoke("desktop:get-version"),
    restart: () => ipcRenderer.send("desktop:restart"),
    setState: (state: unknown) => ipcRenderer.send("desktop:state", state),
    onCommand: (callback: (command: string) => void) => {
      const listener = (_event: unknown, command: string) => callback(command);
      ipcRenderer.on("desktop:command", listener);
      return () => {
        ipcRenderer.off("desktop:command", listener);
      };
    },
  });
}
