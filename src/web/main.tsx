import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { Toaster } from "./components/ui/toast";
import { registerServiceWorker } from "./lib/register-service-worker";
import "./styles.css";

registerServiceWorker(window.location);

const root = document.getElementById("root");
if (!root) throw new Error("#root missing from index.html");

createRoot(root).render(
  <StrictMode>
    <App />
    <Toaster />
  </StrictMode>,
);
