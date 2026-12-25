import { useEffect, useEffectEvent, useRef } from "react";
import { useNavigate } from "react-router";

import { focusPageSearch, isPlainKey, NEW_RECORD_EVENT } from "@/lib/shortcuts/keys";

const G_SEQUENCE_MS = 1500;

export interface GlobalShortcutHandlers {
  openPalette: () => void;
  openHelp: () => void;
  toggleSidebar: () => void;
  /** `g` then <code> → path, e.g. { KeyT: "/", KeyI: "/inbox" } */
  goTargets: Record<string, string>;
}

/**
 * Global shortcuts (DESIGN.md 7): Ctrl+K palette · Ctrl+/ or ? help · / page search · [ sidebar ·
 * g then t/i/c/p/d/m/k go to a screen · n new record (dispatched to the page).
 */
export function useGlobalShortcuts(handlers: GlobalShortcutHandlers): void {
  const navigate = useNavigate();
  const gPressedAt = useRef<number | null>(null);

  const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const mod = e.ctrlKey || e.metaKey;

    // Modifier shortcuts work everywhere, also inside text fields.
    if (mod && !e.altKey && !e.shiftKey && e.code === "KeyK") {
      e.preventDefault();
      handlers.openPalette();
      return;
    }
    if (mod && !e.altKey && e.code === "Slash") {
      e.preventDefault();
      handlers.openHelp();
      return;
    }
    if (!isPlainKey(e)) {
      gPressedAt.current = null;
      return;
    }

    const pending = gPressedAt.current;
    if (pending !== null && Date.now() - pending < G_SEQUENCE_MS) {
      gPressedAt.current = null;
      const to = handlers.goTargets[e.code];
      if (to && !e.shiftKey) {
        e.preventDefault();
        void navigate(to);
      }
      return;
    }
    gPressedAt.current = null;

    switch (e.code) {
      case "KeyG":
        if (!e.shiftKey) {
          gPressedAt.current = Date.now();
          e.preventDefault();
        }
        return;
      case "BracketLeft":
        if (!e.shiftKey) {
          e.preventDefault();
          handlers.toggleSidebar();
        }
        return;
      case "Slash":
        e.preventDefault();
        if (e.shiftKey) handlers.openHelp();
        else if (!focusPageSearch()) handlers.openPalette();
        return;
      case "KeyN":
        if (!e.shiftKey) window.dispatchEvent(new CustomEvent(NEW_RECORD_EVENT));
        return;
    }
  });

  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKeyDown(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
}
