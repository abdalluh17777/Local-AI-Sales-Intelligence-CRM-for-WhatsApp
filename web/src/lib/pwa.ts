// PWA: service-worker registration (production builds only) and the «تثبيت التطبيق» prompt. Chrome and Edge fire
// `beforeinstallprompt` when the app is installable (manifest + service worker + 127.0.0.1/HTTPS); we keep the event
// and let the settings page call `prompt()` from a click. `initPwa()` runs once from main.tsx, before React renders,
// so an early event is not missed.

import { useSyncExternalStore } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
}

export interface PwaState {
  /** An install prompt is available (the button is enabled). */
  canInstall: boolean;
  /** Installed during this session (`appinstalled`) or running as the installed app. */
  installed: boolean;
  /** Running in the installed app's own window. */
  standalone: boolean;
  /** A service worker controls the page. */
  serviceWorker: boolean;
}

let deferred: BeforeInstallPromptEvent | null = null;
let state: PwaState = { canInstall: false, installed: false, standalone: false, serviceWorker: false };
const listeners = new Set<() => void>();

function set(patch: Partial<PwaState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function isStandalone(): boolean {
  try {
    return window.matchMedia("(display-mode: standalone)").matches || window.matchMedia("(display-mode: window-controls-overlay)").matches;
  } catch {
    return false;
  }
}

let started = false;

/** Listens for the install prompt and registers /sw.js in production (never in `vite dev`). */
export function initPwa(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  const standalone = isStandalone();
  set({ standalone, installed: standalone });
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    set({ canInstall: true });
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    set({ canInstall: false, installed: true });
  });
  if (!import.meta.env.PROD || window.top !== window) return;
  let container: ServiceWorkerContainer | undefined;
  try {
    container = navigator.serviceWorker; // throws in sandboxed or opaque-origin contexts
  } catch {
    return;
  }
  if (!container) return;
  const sw = container;
  const register = () => {
    sw.register("/sw.js", { scope: "/" })
      .then(() => sw.ready)
      .then(() => set({ serviceWorker: true }))
      .catch(() => {
        /* no service worker (private window, blocked): the app works the same, only without the offline shell */
      });
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

/** Shows the browser's install dialog; resolves with the user's choice (null when no prompt is available). */
export async function promptInstall(): Promise<"accepted" | "dismissed" | null> {
  const event = deferred;
  if (!event) return null;
  deferred = null;
  set({ canInstall: false });
  await event.prompt();
  const choice = await event.userChoice;
  if (choice.outcome === "accepted") set({ installed: true });
  return choice.outcome;
}

export function usePwa(): PwaState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => state,
  );
}
