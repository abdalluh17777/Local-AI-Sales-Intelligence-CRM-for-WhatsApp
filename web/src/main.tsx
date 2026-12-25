import "@/styles/globals.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "@/app/App";
import { initPwa } from "@/lib/pwa";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing in index.html");

// Install prompt listener and, in production builds only, the service worker (public/sw.js).
initPwa();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
