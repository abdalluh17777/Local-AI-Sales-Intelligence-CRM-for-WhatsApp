// URL state of /deals: view (kanban | table), pipeline, filters, table sort and paging — so views are linkable.

import { useCallback } from "react";
import { useSearchParams } from "react-router";

import type { Deal } from "@/features/shared-crm/types";

export type DealsView = "kanban" | "table";

export interface DealsUrl {
  view: DealsView;
  pipeline: string | null;
  owner: string | null;
  plans: string[];
  status: Deal["status"] | null;
  q: string;
  sort: string | null;
  page: number;
  size: number;
}

/** Sort fields GET /api/deals accepts. */
export const SORT_FIELDS = ["value_sar", "probability", "expected_close_on", "title", "created_at", "updated_at"] as const;
export const PAGE_SIZES = [25, 50, 100, 200];
const DEFAULT_SIZE = 50;

const KEYS: Record<keyof DealsUrl, string> = {
  view: "view",
  pipeline: "pipeline",
  owner: "owner",
  plans: "plan",
  status: "status",
  q: "q",
  sort: "sort",
  page: "page",
  size: "size",
};

function positive(value: string | null, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function parse(params: URLSearchParams): DealsUrl {
  const status = params.get("status");
  const sort = params.get("sort");
  const size = positive(params.get("size"), DEFAULT_SIZE);
  return {
    view: params.get("view") === "table" ? "table" : "kanban",
    pipeline: params.get("pipeline") || null,
    owner: params.get("owner") || null,
    plans: params.getAll("plan").filter(Boolean),
    status: status === "open" || status === "won" || status === "lost" ? status : null,
    q: params.get("q") ?? "",
    sort: sort && (SORT_FIELDS as readonly string[]).includes(sort.replace(/^-/, "")) ? sort : null,
    page: positive(params.get("page"), 1),
    size: PAGE_SIZES.includes(size) ? size : DEFAULT_SIZE,
  };
}

/** Parsed URL state and a patcher; changing a filter (anything but page/size/view/sort) goes back to page 1. */
export function useDealsUrl(): [DealsUrl, (patch: Partial<DealsUrl>) => void] {
  const [params, setParams] = useSearchParams();
  const update = useCallback(
    (patch: Partial<DealsUrl>) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [field, value] of Object.entries(patch) as [keyof DealsUrl, DealsUrl[keyof DealsUrl]][]) {
            const key = KEYS[field];
            next.delete(key);
            if (Array.isArray(value)) value.forEach((v) => next.append(key, v));
            else if (value !== null && value !== undefined && value !== "") {
              if (field === "view" && value === "kanban") continue;
              if (field === "page" && value === 1) continue;
              if (field === "size" && value === DEFAULT_SIZE) continue;
              next.set(key, String(value));
            }
          }
          if (Object.keys(patch).some((k) => !["page", "size", "view", "sort"].includes(k))) next.delete("page");
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  return [parse(params), update];
}
