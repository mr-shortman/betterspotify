/** The desktop app: a window around the web app of the server, which keeps running in the tray. */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import electronUpdater from "electron-updater";
import { app, BrowserWindow, ipcMain, net, session, shell, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { HIDDEN_FLAG, LinuxAutostart, WindowsAutostart, type Autostart } from "./autostart.js";
import { CdReader } from "./cd.js";
import { addTextFieldMenu, setAppMenu } from "./menu.js";
import { localeFrom, texts, type Locale } from "./messages.js";
import { adoptAutostart, adoptUserData } from "./oldName.js";
import { findServer, isFrom, probe } from "./server.js";
import { SettingsFile } from "./settings.js";
import { AppTray, type PlayerState } from "./tray.js";
import { replaceableAppImage, startAfterExit, Updates } from "./updates.js";

const RETRY_MS = 5000;
const ERR_ABORTED = -3;
const SETUP_PAGE = join(import.meta.dirname, "setup.html");
const SETUP_URL = pathToFileURL(SETUP_PAGE).href;
const ICON = join(import.meta.dirname, "icon-192.png");
/**
 * `persistent-storage` keeps the offline music from being thrown away when the disk gets full, `fileSystem` lets the page
 * keep it in a folder the user picked.
 */
const PERMISSIONS = ["clipboard-sanitized-write", "fullscreen", "persistent-storage", "fileSystem"];

/** `appId` of electron-builder.yml, which is also in the shortcuts of the installer: Windows compares them. */
const APP_ID = "io.github.mr-shortman.homejam";

function createAutostart(): Autostart {
  const development = [process.execPath, app.getAppPath()] as const;
  if (process.platform === "win32") return new WindowsAutostart(app, app.isPackaged ? [process.execPath] : development);
  const folder = join(app.getPath("appData"), "autostart");
  const path = join(folder, "homejam.desktop");
  adoptAutostart(folder, path);
  const autostart = new LinuxAutostart(
    path,
    app.isPackaged ? [process.env.APPIMAGE ?? process.execPath] : development,
  );
  autostart.refresh();
  return autostart;
}

function start(): void {
  const settings = new SettingsFile(join(app.getPath("userData"), "settings.json"));
  const autostart = createAutostart();
  let locale: Locale = localeFrom(app.getLocale());
  let player: PlayerState = { track: null, isPlaying: false };
  let quitting = false;
  let retry: NodeJS.Timeout | null = null;

  const { width, height, maximized, server: knownServer } = settings.get();
  const window = new BrowserWindow({
    width,
    height,
    minWidth: 380,
    minHeight: 480,
    show: false,
    backgroundColor: "#031119",
    icon: ICON,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      // Another device may hand over the music while nobody has clicked here yet.
      autoplayPolicy: "no-user-gesture-required",
      // Would load dictionaries from Google.
      spellcheck: false,
    },
  });
  const contents = window.webContents;

  function open(): void {
    if (window.isMinimized()) window.restore();
    if (!window.isVisible() && settings.get().maximized) window.maximize();
    window.show();
    window.focus();
  }

  function rememberSize(): void {
    const size = window.getNormalBounds();
    settings.update({ width: size.width, height: size.height, maximized: window.isMaximized() });
  }

  const appImage = replaceableAppImage(app.isPackaged, process.env.APPIMAGE);
  // Not `autoUpdater`: it goes by a file that the pacman package leaves behind in the shared build folder.
  const updates = appImage === null ? null : new Updates(new electronUpdater.AppImageUpdater(), () => showTexts());

  /** The updater replaces the file on the way out. */
  function restart(): void {
    if (appImage !== null) startAfterExit(appImage);
    app.quit();
  }

  const tray = new AppTray(ICON, {
    open,
    quit: () => app.quit(),
    restart,
    player: (command) => {
      if (isFrom(settings.get().server, contents.getURL())) contents.send("desktop:command", command);
    },
  });

  function showTexts(): void {
    const update = updates?.ready ?? null;
    tray.update(texts[locale], player, update);
    setAppMenu(texts[locale], update, { changeServer: () => void askForServer(), restart });
  }

  function stopRetrying(): void {
    if (retry !== null) clearInterval(retry);
    retry = null;
  }

  function resetPlayer(): void {
    player = { track: null, isPlaying: false };
    showTexts();
  }

  function loadServer(origin: string): void {
    stopRetrying();
    // Failures arrive in did-fail-load.
    contents.loadURL(origin).catch(() => undefined);
  }

  async function askForServer(): Promise<void> {
    stopRetrying();
    resetPlayer();
    await contents.loadFile(SETUP_PAGE).catch(() => undefined);
    open();
  }

  /** The same page, but it goes on by itself: after the login the network is often not there yet. */
  function waitForServer(origin: string): void {
    stopRetrying();
    resetPlayer();
    let busy = false;
    retry = setInterval(() => {
      if (busy) return;
      busy = true;
      void probe(origin, net.fetch).then((found) => {
        busy = false;
        if (found !== null && retry !== null) loadServer(origin);
      });
    }, RETRY_MS);
    contents.loadFile(SETUP_PAGE).catch(() => undefined);
  }

  function fromServer(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return isFrom(settings.get().server, event.senderFrame?.url ?? "");
  }

  function fromSetup(event: IpcMainInvokeEvent): boolean {
    return event.senderFrame?.url === SETUP_URL;
  }

  ipcMain.handle("setup:load", (event) => {
    if (!fromSetup(event)) return null;
    return { locale, texts: texts[locale], server: settings.get().server, waiting: retry !== null };
  });
  ipcMain.handle("setup:connect", async (event, address: unknown) => {
    if (!fromSetup(event)) return null;
    const found = await findServer(String(address), net.fetch);
    if (found === "invalid" || found === "unreachable") return texts[locale][found];
    settings.update({ server: found });
    loadServer(found);
    return null;
  });
  ipcMain.handle("desktop:get-autostart", (event) => fromServer(event) && autostart.isEnabled());
  ipcMain.handle("desktop:set-autostart", (event, enabled: unknown) => {
    if (!fromServer(event)) return false;
    autostart.set(enabled === true);
    return autostart.isEnabled();
  });
  ipcMain.handle("desktop:get-version", (event) =>
    fromServer(event) ? { installed: app.getVersion(), ready: updates?.ready ?? null } : null,
  );
  ipcMain.on("desktop:restart", (event) => {
    if (fromServer(event) && updates?.ready) restart();
  });
  ipcMain.on("desktop:change-server", (event) => {
    if (fromServer(event)) void askForServer();
  });
  ipcMain.on("desktop:state", (event, state: PlayerState & { locale: unknown }) => {
    if (!fromServer(event)) return;
    const { track } = state;
    player = {
      track: track ? { title: String(track.title), artist: String(track.artist) } : null,
      isPlaying: state.isPlaying === true,
    };
    locale = localeFrom(String(state.locale));
    showTexts();
  });

  // Only on Linux: for Windows there are no programs in the package.
  const cd =
    process.platform === "linux"
      ? new CdReader({
          tools: join(process.resourcesPath, "tools"),
          temporary: app.getPath("temp"),
          device: process.env.HOMEJAM_CD,
          onProgress: (number, done) => {
            if (isFrom(settings.get().server, contents.getURL())) contents.send("desktop:cd-progress", number, done);
          },
        })
      : null;
  ipcMain.handle("desktop:cd-state", (event) => (fromServer(event) && cd !== null ? cd.getState() : { state: "no_drive" }));
  ipcMain.handle("desktop:cd-read", (event, disc: unknown, number: unknown, tags: unknown, cover: unknown) =>
    fromServer(event) && cd !== null ? cd.read(disc, number, tags, cover) : { error: "read_failed" },
  );
  ipcMain.on("desktop:cd-cancel", (event) => {
    if (fromServer(event)) cd?.cancel();
  });
  // The page that waited for the song is gone.
  contents.on("did-navigate", () => cd?.cancel());
  contents.on("render-process-gone", () => cd?.cancel());

  contents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
    const { server } = settings.get();
    if (isMainFrame && code !== ERR_ABORTED && server !== null && isFrom(server, url)) waitForServer(server);
  });
  contents.on("did-navigate", (_event, url, status) => {
    const { server } = settings.get();
    // The proxy in front of the server answers while the server itself restarts.
    if (status >= 500 && server !== null && isFrom(server, url)) waitForServer(server);
  });

  function openInBrowser(url: string): void {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
  }
  contents.setWindowOpenHandler(({ url }) => {
    openInBrowser(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event) => {
    if (isFrom(settings.get().server, event.url)) return;
    event.preventDefault();
    openInBrowser(event.url);
  });
  addTextFieldMenu(contents, () => texts[locale]);

  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(PERMISSIONS.includes(permission) && isFrom(settings.get().server, details.requestingUrl));
  });
  // Without it the folder would have to be picked again after every start. The rest is what Electron does by itself.
  session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) =>
    permission === "fileSystem"
      ? isFrom(settings.get().server, origin)
      : permission !== "deprecated-sync-clipboard-read",
  );

  window.on("close", (event) => {
    rememberSize();
    if (quitting) return;
    event.preventDefault();
    window.hide();
  });
  app.on("before-quit", () => {
    quitting = true;
    cd?.cancel();
  });
  // Windows shuts down or the user logs out: neither "close" nor "before-quit" come by themselves.
  window.on("session-end", () => {
    rememberSize();
    app.quit();
  });
  app.on("second-instance", (_event, argv) => {
    if (!argv.includes(HIDDEN_FLAG)) open();
  });

  showTexts();
  updates?.start();
  if (!process.argv.includes(HIDDEN_FLAG)) {
    window.once("ready-to-show", () => {
      if (maximized) window.maximize();
      window.show();
    });
  }
  if (knownServer === null) void contents.loadFile(SETUP_PAGE);
  else loadServer(knownServer);
}

// Before anything opens files in it.
app.setPath("userData", adoptUserData(app.getPath("appData"), app.getPath("userData")));
if (process.platform === "win32") app.setAppUserModelId(APP_ID);
if (app.requestSingleInstanceLock()) void app.whenReady().then(start);
else app.quit();
