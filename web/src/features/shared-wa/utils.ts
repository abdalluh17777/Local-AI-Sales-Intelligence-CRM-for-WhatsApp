// Non-component helpers shared by the screens.

import type { Option } from "@/features/shared-wa/components/form";
import type { PreflightReason } from "@/features/shared-wa/types";

/** Options from a label map ({value: label}). */
export function optionsOf(map: Record<string, string>, keys?: string[]): Option[] {
  return (keys ?? Object.keys(map)).map((k) => ({ value: k, label: map[k] ?? k }));
}

/** Reasons from a `preflight` object ({reasons: [...]}); tolerant of unknown shapes. */
export function preflightReasons(preflight: unknown): PreflightReason[] {
  if (!preflight || typeof preflight !== "object") return [];
  const raw = (preflight as { reasons?: unknown }).reasons;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r): PreflightReason | null => {
      if (typeof r === "string") return { code: r };
      if (r && typeof r === "object" && typeof (r as PreflightReason).code === "string") return r as PreflightReason;
      return null;
    })
    .filter((r): r is PreflightReason => r !== null);
}
