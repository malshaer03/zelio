import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { Toaster } from "./components/ui/toast";
import { registerServiceWorker } from "./lib/register-service-worker";
import { applyTheme, readTheme } from "./lib/theme";
import "./styles.css";

registerServiceWorker(window.location);

// The inline script in index.html already did this before paint; doing it here
// too keeps a mounted app correct when the document started without one.
applyTheme(readTheme());

const root = document.getElementById("root");
if (!root) throw new Error("#root missing from index.html");

createRoot(root).render(
  <StrictMode>
    <App />
    <Toaster />
  </StrictMode>,
);
