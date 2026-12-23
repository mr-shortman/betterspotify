import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./index.css";
import { restoreAppearance } from "./theme/appearance";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");
restoreAppearance();
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
