/** Texts outside the web app: tray, menu and the page that asks for the server. */

const en = {
  open: "Open Homejam",
  play: "Play",
  pause: "Pause",
  next: "Next track",
  previous: "Previous track",
  quit: "Quit",
  restartToUpdate: "Restart with version {version}",
  edit: "Edit",
  view: "View",
  changeServer: "Change server…",
  closeWindow: "Close window",
  undo: "Undo",
  redo: "Redo",
  cut: "Cut",
  copy: "Copy",
  paste: "Paste",
  selectAll: "Select all",
  reload: "Reload",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  zoomReset: "Actual size",
  fullscreen: "Full screen",
  devTools: "Developer tools",
  step: "Step 1 of 2",
  setupTitle: "Connect to your server",
  setupHint: "The address you open in the browser.",
  address: "Server address",
  nextStep: "Next",
  connect: "Connect",
  connecting: "Connecting…",
  waitingTitle: "Server not reachable",
  waitingHint: "The app connects as soon as the server answers.",
  invalid: "This is not a valid address.",
  unreachable: "No Homejam server answers at this address.",
};

export type Texts = typeof en;
export type Locale = "en" | "de";

const de: Texts = {
  open: "Homejam öffnen",
  play: "Wiedergabe",
  pause: "Pause",
  next: "Nächster Titel",
  previous: "Vorheriger Titel",
  quit: "Beenden",
  restartToUpdate: "Neu starten mit Version {version}",
  edit: "Bearbeiten",
  view: "Ansicht",
  changeServer: "Server wechseln…",
  closeWindow: "Fenster schließen",
  undo: "Rückgängig",
  redo: "Wiederholen",
  cut: "Ausschneiden",
  copy: "Kopieren",
  paste: "Einfügen",
  selectAll: "Alles auswählen",
  reload: "Neu laden",
  zoomIn: "Vergrößern",
  zoomOut: "Verkleinern",
  zoomReset: "Originalgröße",
  fullscreen: "Vollbild",
  devTools: "Entwicklerwerkzeuge",
  step: "Schritt 1 von 2",
  setupTitle: "Mit deinem Server verbinden",
  setupHint: "Die Adresse, die du im Browser öffnest.",
  address: "Serveradresse",
  nextStep: "Weiter",
  connect: "Verbinden",
  connecting: "Verbinde…",
  waitingTitle: "Server nicht erreichbar",
  waitingHint: "Die App verbindet sich, sobald der Server antwortet.",
  invalid: "Das ist keine gültige Adresse.",
  unreachable: "Unter dieser Adresse antwortet kein Homejam-Server.",
};

export const texts: Record<Locale, Texts> = { en, de };

export function localeFrom(language: string): Locale {
  return language.toLowerCase().startsWith("de") ? "de" : "en";
}
