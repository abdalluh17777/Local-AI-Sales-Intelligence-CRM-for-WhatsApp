// Keyboard helpers. Single-key shortcuts match KeyboardEvent.code (the physical key) so they work on the
// Arabic layout too, and are ignored while typing in a field or while a dialog/menu is open (DESIGN.md 7).

const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"]);

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !NON_TEXT_INPUTS.has((target as HTMLInputElement).type);
  return target.closest('[role="combobox"], [role="textbox"]') !== null;
}

export function isOverlayOpen(): boolean {
  return (
    document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]',
    ) !== null
  );
}

/** True for a plain key press that may trigger a single-key shortcut. */
export function isPlainKey(e: KeyboardEvent): boolean {
  return !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing && !isEditableTarget(e.target) && !isOverlayOpen();
}

/** Pages listen for this to implement `n` (new record of the current page). */
export const NEW_RECORD_EVENT = "salesai:new-record";

/** Element a page marks with `data-page-search` receives focus on `/`. */
export function focusPageSearch(): boolean {
  const el = document.querySelector<HTMLElement>("[data-page-search]");
  if (!el) return false;
  el.focus();
  return true;
}
