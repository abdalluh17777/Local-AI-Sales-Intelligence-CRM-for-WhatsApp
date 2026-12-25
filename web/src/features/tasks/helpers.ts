// Pure helpers of the tasks screen: option lists, priority colours, URL state ↔ API filter, week arithmetic,
// client-side filtering of calendar days (GET /api/tasks/calendar only filters by assignee).

import type { SortingState } from "@tanstack/react-table";

import type { Option } from "@/features/shared-crm/components/bits";
import { addDays, fromRiyadhInput, riyadhDay, weekStart } from "@/features/shared-crm/format";
import { crm } from "@/features/shared-crm/i18n";
import type { Task, TaskKind, TaskPriority, TaskStatus } from "@/features/shared-crm/types";
import type { TaskFilter } from "@/features/tasks/api";
import { matchesQuery } from "@/lib/text";

export const TASK_KINDS: TaskKind[] = ["call", "followup", "demo", "send", "other"];
export const TASK_PRIORITIES: TaskPriority[] = ["high", "medium", "low"];
export const TASK_STATUSES: TaskStatus[] = ["open", "done", "cancelled"];
export const RECURRENCES = ["daily", "weekly", "monthly", "weekdays"] as const;

const options = (keys: readonly string[], labels: Record<string, string>): Option[] =>
  keys.map((k) => ({ value: k, label: labels[k] ?? k }));

export const KIND_OPTIONS = options(TASK_KINDS, crm.taskKind);
export const PRIORITY_OPTIONS = options(TASK_PRIORITIES, crm.taskPriority);
export const STATUS_OPTIONS = options(TASK_STATUSES, crm.taskStatus);
export const RECURRENCE_OPTIONS = options(RECURRENCES, crm.recurrence);

/** Priority dot colour (the label is always shown or read out next to it). */
export const PRIORITY_DOT: Record<string, string> = { high: "bg-bad", medium: "bg-warn", low: "bg-faint" };

export type TaskView = "list" | "board" | "week";
export const TASK_VIEWS: TaskView[] = ["list", "board", "week"];

/** Default status filter when the URL has none: open tasks. */
export const DEFAULT_STATUS: TaskStatus[] = ["open"];
export const DEFAULT_PAGE_SIZE = 50;
export const PAGE_SIZES = [25, 50, 100, 200];
/** Server-side sortable columns of the list (GET /api/tasks `sort`). */
export const SORTABLE = ["title", "priority", "due_at", "created_at", "updated_at", "status"] as const;

export interface TaskUrlFilters {
  assignee: string | null;
  status: string[];
  /** True when the URL sets `status` (false → the default "open" filter). */
  statusExplicit: boolean;
  kind: string[];
  company: string | null;
  overdue: boolean;
  q: string;
}

export interface TaskUrlState {
  view: TaskView;
  filters: TaskUrlFilters;
  page: number;
  pageSize: number;
  sort: string | null;
  /** Sunday that starts the week shown by the week view ("YYYY-MM-DD"). */
  week: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function positiveInt(value: string | null, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** Reads the screen state from the URL (`?view=week&week=2026-10-04&status=open&kind=call…`). */
export function parseTaskUrl(params: URLSearchParams, today = riyadhDay()): TaskUrlState {
  const viewParam = params.get("view");
  const view = TASK_VIEWS.find((v) => v === viewParam) ?? "list";
  const statusExplicit = params.has("status");
  const status = statusExplicit
    ? params.getAll("status").filter((s) => s && s !== "all")
    : [...DEFAULT_STATUS];
  const weekParam = params.get("week");
  const sizeParam = positiveInt(params.get("size"), DEFAULT_PAGE_SIZE);
  return {
    view,
    filters: {
      assignee: params.get("assignee") || null,
      status,
      statusExplicit,
      kind: params.getAll("kind").filter(Boolean),
      company: params.get("company") || null,
      overdue: params.get("overdue") === "1",
      q: params.get("q") ?? "",
    },
    page: positiveInt(params.get("page"), 1),
    pageSize: PAGE_SIZES.includes(sizeParam) ? sizeParam : DEFAULT_PAGE_SIZE,
    sort: params.get("sort") || null,
    week: weekStart(weekParam && DAY.test(weekParam) ? weekParam : today),
  };
}

export type UrlPatch = Record<string, string | string[] | null | undefined>;

/** New URLSearchParams with `patch` applied (null/""/[] remove a key). */
export function patchParams(prev: URLSearchParams, patch: UrlPatch): URLSearchParams {
  const next = new URLSearchParams(prev);
  for (const [key, value] of Object.entries(patch)) {
    next.delete(key);
    if (value === null || value === undefined) continue;
    if (Array.isArray(value)) value.forEach((v) => next.append(key, v));
    else if (value !== "") next.set(key, value);
  }
  return next;
}

/** URL value for a status selection: [] → "all" (so the default "open" does not come back). */
export function statusParam(status: string[]): string[] {
  return status.length ? status : ["all"];
}

/** URL patch that resets every filter (view, week and page size stay). */
export const CLEAR_FILTERS: UrlPatch = { assignee: null, status: null, kind: null, company: null, overdue: null, q: null };

/** True when any filter differs from the defaults. */
export function hasActiveFilters(f: TaskUrlFilters): boolean {
  return Boolean(f.assignee || f.kind.length || f.company || f.overdue || f.q.trim() || f.statusExplicit);
}

/** Filters shared by the list and the board (status, paging and sort are added by each view). */
export function baseApiFilter(f: TaskUrlFilters, q: string): TaskFilter {
  return {
    assignee_user_id: f.assignee ?? undefined,
    kind: f.kind.length ? f.kind : undefined,
    company_id: f.company ?? undefined,
    overdue: f.overdue || undefined,
    q: q.trim() || undefined,
  };
}

/** "due_at" → [{id:"due_at", desc:false}], "-priority" → [{id:"priority", desc:true}]. */
export function sortToState(sort: string | null): SortingState {
  if (!sort) return [];
  const desc = sort.startsWith("-");
  const id = desc ? sort.slice(1) : sort;
  return (SORTABLE as readonly string[]).includes(id) ? [{ id, desc }] : [];
}

export function stateToSort(state: SortingState): string | null {
  const first = state[0];
  return first ? `${first.desc ? "-" : ""}${first.id}` : null;
}

/** The 7 days ("YYYY-MM-DD", Sunday first) of the week starting at `start`. */
export function weekDays(start: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Due time of a new task created from a day column: 09:30 Riyadh time that day (ISO, UTC). */
export function dueAtDay(day: string): string | null {
  return fromRiyadhInput(`${day}T09:30`);
}

/**
 * Client-side filter for calendar days: the calendar endpoint filters by assignee only, so kind, company, overdue,
 * search and an explicitly chosen status are applied here. Without an explicit status the week shows open and done
 * tasks (done ones struck through).
 */
export function matchesWeekFilter(task: Task, f: TaskUrlFilters, q: string): boolean {
  if (f.statusExplicit && f.status.length && !f.status.includes(task.status)) return false;
  if (f.kind.length && !f.kind.includes(task.kind)) return false;
  if (f.company && task.company_id !== f.company) return false;
  if (f.overdue && !(task.is_overdue && task.status === "open")) return false;
  const term = q.trim();
  if (term && !matchesQuery(`${task.title} ${task.company_name ?? ""}`, term)) return false;
  return true;
}

/** include_done for the calendar request: needed unless the user explicitly filters on open tasks only. */
export function weekIncludesDone(f: TaskUrlFilters): boolean {
  return !f.statusExplicit || f.status.length === 0 || f.status.some((s) => s !== "open");
}
