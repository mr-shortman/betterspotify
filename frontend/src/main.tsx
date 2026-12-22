import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./index.css";
import { nativeApp } from "./native/app";
import { handleBack } from "./native/back";
import { restoreAppearance } from "./theme/appearance";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");
restoreAppearance();
if (nativeApp !== null) {
  const app = nativeApp;
  app.on("back", () => handleBack(app));
}
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
