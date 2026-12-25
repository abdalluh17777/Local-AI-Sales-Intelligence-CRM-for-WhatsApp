/** Dispatch on window to open the shift panel from anywhere (command palette, Today page). */
export const OPEN_SHIFT_PANEL_EVENT = "salesai:open-shift-panel";

export function openShiftPanel() {
  window.dispatchEvent(new CustomEvent(OPEN_SHIFT_PANEL_EVENT));
}
