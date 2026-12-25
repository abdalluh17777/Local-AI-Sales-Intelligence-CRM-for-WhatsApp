// Chart constants (the CSS variables are defined in components/viz.css, scoped to `.wa-viz`).

/** Categorical series colours in fixed order (never cycled; fold extra series into "أخرى"). */
export const SERIES = ["var(--viz-1)", "var(--viz-2)", "var(--viz-3)", "var(--viz-4)"] as const;
/** Sequential blue ramp, index 0 = nothing … 7 = most (heatmaps). */
export const SEQ = Array.from({ length: 8 }, (_, i) => `var(--viz-seq-${i})`);
export const GRID = "var(--viz-grid)";

/** RTL axes: time and categories flow from the start (right) edge, the value axis sits on the right. */
export const RTL_X = { reversed: true } as const;
export const RTL_Y = { orientation: "right" as const };
/** 4 px rounded data end, square at the baseline (vertical bars). */
export const BAR_RADIUS: [number, number, number, number] = [4, 4, 0, 0];
/** Horizontal bars grow from the start (right) edge in RTL: round the data end on the left. */
export const BAR_RADIUS_H: [number, number, number, number] = [4, 0, 0, 4];

/**
 * Count axis props: small maxima get one tick per unit (0…max) instead of Recharts' default five nice ticks
 * (which would draw 0–4 for a single message); larger maxima keep the default.
 */
export function countAxis(max: number): { domain: [number, number | "auto"]; tickCount?: number; allowDecimals: false } {
  const m = Math.max(1, Math.ceil(Number.isFinite(max) ? max : 0));
  return m <= 4 ? { domain: [0, m], tickCount: m + 1, allowDecimals: false } : { domain: [0, "auto"], allowDecimals: false };
}
