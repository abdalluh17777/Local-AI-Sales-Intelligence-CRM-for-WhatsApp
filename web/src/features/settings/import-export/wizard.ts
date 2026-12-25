// Pure helpers for the import wizard (mapping direction, decisions, sample rows).

import type { ImportAnalysis, ImportDecision, ImportMode, ImportPreview } from "@/features/shared-crm/types";

export const STEP_COUNT = 6;
export const MODES: ImportMode[] = ["append", "update_and_append", "review"];
export const DECISIONS: ImportDecision[] = ["skip", "update", "create"];

/** header → target field key (null = ignored). */
export type Assignments = Record<string, string | null>;

/**
 * The API's `suggested_mapping` is target field → source header. Assignments are kept per header (one select per
 * column), so the mapping is inverted here.
 */
export function assignmentsFrom(analysis: ImportAnalysis): Assignments {
  const out: Assignments = Object.fromEntries(analysis.headers.map((h) => [h, null]));
  for (const [target, header] of Object.entries(analysis.suggested_mapping)) {
    if (header in out && !Object.values(out).includes(target)) out[header] = target;
  }
  return out;
}

/** Assignments → the API's mapping (target field → header). */
export function mappingFrom(assignments: Assignments): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const [header, target] of Object.entries(assignments)) if (target) mapping[target] = header;
  return mapping;
}

/** Assigns `target` to `header`; a target can map to one column only, so it is taken away from any other column. */
export function assign(assignments: Assignments, header: string, target: string | null): Assignments {
  const next: Assignments = {};
  for (const [h, t] of Object.entries(assignments)) next[h] = target && t === target ? null : t;
  next[header] = target;
  return next;
}

/** The sheet the API suggests, or the first sheet with a company-name column, or the first sheet. */
export function initialSheet(analysis: ImportAnalysis): string | null {
  return analysis.suggested_sheet ?? analysis.sheets.find((s) => s.has_name)?.name ?? analysis.sheets[0]?.name ?? null;
}

export function auditSheetNames(analysis: ImportAnalysis | null): string[] {
  return Object.entries(analysis?.audit_sheets ?? {})
    .filter(([, present]) => present)
    .map(([name]) => name);
}

/** Same rule as the API's default_decision (services/imports.py), for when the mode changes after the preview. */
export function defaultDecision(dup: ImportPreview["duplicates"][number], mode: ImportMode): ImportDecision {
  if (!dup.matches.length) return "create";
  if (dup.matches[0]?.strength === "strong" && mode === "update_and_append") return "update";
  return "skip";
}

export function effectiveDecision(
  dup: ImportPreview["duplicates"][number],
  chosen: Record<string, ImportDecision>,
  mode: ImportMode,
  previewMode: ImportMode,
): ImportDecision {
  return chosen[String(dup.row)] ?? (mode === previewMode ? dup.default_decision : defaultDecision(dup, mode));
}

/** Display text of a cell value from the analysis sample rows. */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

export function parseHeaderRow(text: string): number | null {
  if (!/^\d{1,4}$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n >= 1 && n <= 1000 ? n : null;
}
