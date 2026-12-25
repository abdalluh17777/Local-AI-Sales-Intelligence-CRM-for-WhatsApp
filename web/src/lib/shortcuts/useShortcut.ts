import { useEffect, useEffectEvent } from "react";

import { isPlainKey, NEW_RECORD_EVENT } from "@/lib/shortcuts/keys";

/**
 * Page-level single-key shortcut, by physical key code ("KeyA", "KeyJ", "ArrowDown", …).
 * Skipped while typing in a field, while a dialog/menu is open, or with Ctrl/Alt/Meta held.
 *
 *   useShortcut("KeyA", approveSelected);
 *   useShortcut("KeyJ", next, { shift: false });
 */
export function useShortcut(
  code: string,
  handler: (e: KeyboardEvent) => void,
  options: { shift?: boolean; enabled?: boolean } = {},
): void {
  const { shift = false, enabled = true } = options;
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.code !== code || e.shiftKey !== shift || !isPlainKey(e)) return;
    e.preventDefault();
    handler(e);
  });
  useEffect(() => {
    if (!enabled) return;
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [enabled]);
}

/** `n` → new record of the current page (the global handler dispatches NEW_RECORD_EVENT). */
export function useNewRecordShortcut(handler: () => void, enabled = true): void {
  const onNew = useEffectEvent(() => handler());
  useEffect(() => {
    if (!enabled) return;
    const listener = () => onNew();
    window.addEventListener(NEW_RECORD_EVENT, listener);
    return () => window.removeEventListener(NEW_RECORD_EVENT, listener);
  }, [enabled]);
}
