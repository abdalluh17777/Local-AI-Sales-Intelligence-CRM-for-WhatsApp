// Helpers for the stage editor (kept out of the .tsx files: react-refresh wants components only there).

import { useQueryClient } from "@tanstack/react-query";

import { dealKeys } from "@/features/deals/api";
import type { Pipeline, Stage } from "@/features/shared-crm/types";

/** Copy of `items` with the element at `from` moved to `to`. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length) return next;
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

export function sortedStages(p: Pipeline | undefined): Stage[] {
  return [...(p?.stages ?? [])].sort((a, b) => a.sort_order - b.sort_order);
}

/** Integer 0..100, or null when the text is not one. */
export function parseProbability(text: string): number | null {
  if (!/^\d{1,3}$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n >= 0 && n <= 100 ? n : null;
}

/** Writes a pipeline returned by a stage mutation into the cached list right away (the refetch follows). */
export function useApplyPipeline() {
  const qc = useQueryClient();
  return (updated: Pipeline | undefined) => {
    if (!updated || typeof updated !== "object" || !("id" in updated)) return;
    qc.setQueryData<Pipeline[]>(dealKeys.pipelines, (old) =>
      old ? old.map((p) => (p.id === updated.id ? { ...p, ...updated } : p)) : old,
    );
  };
}
