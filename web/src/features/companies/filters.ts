// Companies grid state in the URL (linkable views, DESIGN 5): filters, sort, page, page size, saved view.

import type { CompanyFilter } from "@/features/companies/api";

export const DEFAULT_SORT = "-fit_score";
export const DEFAULT_PAGE_SIZE = 50;

const MULTI = ["audit_class", "city", "lifecycle_stage", "tag"] as const;

export function readFilters(p: URLSearchParams): CompanyFilter {
  const f: CompanyFilter = {};
  const q = p.get("q");
  if (q) f.q = q;
  for (const k of MULTI) {
    const v = p.getAll(k).filter(Boolean);
    if (v.length) f[k] = v;
  }
  const owner = p.get("owner_user_id");
  if (owner) f.owner_user_id = owner;
  const verified = p.get("has_verified_mobile");
  if (verified === "true" || verified === "false") f.has_verified_mobile = verified === "true";
  const min = p.get("min_score");
  if (min && !Number.isNaN(Number(min))) f.min_score = Number(min);
  if (p.get("is_archived") === "true") f.is_archived = true;
  return f;
}

/** Replaces the filter keys of `p` with `f` (other keys such as sort/view stay), resetting the page. */
export function writeFilters(p: URLSearchParams, f: CompanyFilter): URLSearchParams {
  const next = new URLSearchParams(p);
  for (const k of ["q", ...MULTI, "owner_user_id", "has_verified_mobile", "min_score", "is_archived", "page"])
    next.delete(k);
  if (f.q) next.set("q", f.q);
  for (const k of MULTI) for (const v of f[k] ?? []) next.append(k, v);
  if (f.owner_user_id) next.set("owner_user_id", f.owner_user_id);
  if (f.has_verified_mobile !== undefined) next.set("has_verified_mobile", String(f.has_verified_mobile));
  if (f.min_score !== undefined) next.set("min_score", String(f.min_score));
  if (f.is_archived) next.set("is_archived", "true");
  return next;
}

export function activeFilterCount(f: CompanyFilter): number {
  return Object.values(f).filter((v) => v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0)).length;
}

/** Query object for /api/companies and /api/exports/companies.* (same names). */
export function filterQuery(f: CompanyFilter): Record<string, string | number | boolean | string[] | undefined> {
  return { ...f };
}

/** Grid columns that can be hidden (the name column always shows). */
export const TOGGLEABLE_COLUMNS = [
  "city",
  "audit_class",
  "fit_score",
  "lifecycle_stage",
  "owner",
  "tags",
  "last_contact",
  "verified",
  "type",
  "targeting_decision",
] as const;
export const DEFAULT_HIDDEN = new Set<string>(["type", "targeting_decision"]);

export interface ColumnPref {
  id: string;
  visible: boolean;
}

/** Saved view → filters_json (CompanyFilter), sort_json (string), columns_json ([{id, visible}]). */
export function viewFilters(raw: unknown): CompanyFilter {
  if (!raw || typeof raw !== "object") return {};
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) v.forEach((x) => p.append(k, String(x)));
    else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") p.set(k, String(v));
  }
  return readFilters(p);
}

export function viewColumns(raw: unknown): Record<string, boolean> | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: Record<string, boolean> = {};
  for (const c of raw as unknown[]) {
    if (c && typeof c === "object" && "id" in c) {
      const col = c as { id: unknown; visible?: unknown };
      if (typeof col.id === "string") out[col.id] = col.visible !== false;
    }
  }
  return out;
}

export function viewSort(raw: unknown): string | null {
  if (typeof raw === "string" && raw) return raw;
  if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0];
  return null;
}
