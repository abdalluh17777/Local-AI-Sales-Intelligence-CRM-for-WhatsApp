// Screen state of /tasks kept in the URL (view, filters, page, sort, week) so every view is linkable.

import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router";

import { riyadhDay } from "@/features/shared-crm/format";
import { parseTaskUrl, patchParams, type TaskUrlState, type UrlPatch } from "@/features/tasks/helpers";

export interface TaskUrlApi extends TaskUrlState {
  /**
   * Applies a patch to the URL. Filter changes go back to page 1 unless `keepPage`; `replace` avoids a history
   * entry per keystroke (search box). A function patch is computed from the latest state, so relative moves
   * («الأسبوع السابق» twice in quick succession) build on each other.
   */
  update: (patch: UrlPatch | ((current: TaskUrlState) => UrlPatch), opts?: { keepPage?: boolean; replace?: boolean }) => void;
}

export function useTaskUrlState(): TaskUrlApi {
  const [params, setParams] = useSearchParams();
  const state = parseTaskUrl(params, riyadhDay());
  // React Router hands every functional update the search params of the last render, so two updates before the
  // URL re-renders would both start from the same URL (the second click on «السابق» was lost). The last requested
  // URL is kept with the rendered URL it was built on: while the render has not caught up, updates chain on it.
  const pending = useRef<{ rendered: string; next: URLSearchParams } | null>(null);
  // A committed URL (the update itself, or Back / a link) ends the chain.
  useEffect(() => {
    pending.current = null;
  }, [params]);
  const update: TaskUrlApi["update"] = (patch, opts = {}) => {
    const rendered = params.toString();
    const base = pending.current?.rendered === rendered ? pending.current.next : params;
    const resolved = typeof patch === "function" ? patch(parseTaskUrl(base, riyadhDay())) : patch;
    const next = patchParams(base, opts.keepPage || "page" in resolved ? resolved : { ...resolved, page: null });
    pending.current = { rendered, next };
    setParams(next, { replace: opts.replace });
  };
  return { ...state, update };
}
