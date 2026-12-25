import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { invalidateCrm } from "@/features/shared-crm/api";
import type { Calendar, Page, Task, TaskComplete, TaskCreate, TaskPatch } from "@/features/shared-crm/types";
import { api } from "@/lib/api/client";

export interface TaskFilter {
  assignee_user_id?: string;
  status?: string[];
  kind?: string[];
  company_id?: string;
  contact_id?: string;
  deal_id?: string;
  due_from?: string;
  due_to?: string;
  overdue?: boolean;
  q?: string;
  page?: number;
  page_size?: number;
  sort?: string;
}

export const taskKeys = {
  all: ["tasks"] as const,
  list: (f: TaskFilter) => ["tasks", "list", f] as const,
  detail: (id: string) => ["tasks", "detail", id] as const,
  calendar: (from: string, to: string, assignee?: string, includeDone?: boolean) =>
    ["tasks", "calendar", from, to, assignee ?? "", Boolean(includeDone)] as const,
};

const enc = encodeURIComponent;

export function useTasks(filter: TaskFilter, enabled = true) {
  return useQuery({
    queryKey: taskKeys.list(filter),
    queryFn: ({ signal }) => api.get<Page<Task>>("/api/tasks", { query: { ...filter }, signal }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useTask(id: string | null | undefined) {
  return useQuery({
    queryKey: taskKeys.detail(id ?? ""),
    queryFn: ({ signal }) => api.get<Task>(`/api/tasks/${enc(id ?? "")}`, { signal }),
    enabled: Boolean(id),
  });
}

/**
 * One task for the drawer: same cache entry as useTask, but only fetched while `enabled` (the drawer is open) and
 * silent (the drawer shows the error inline; a task deleted from the drawer must not toast "not found").
 */
export function useTaskDetail(id: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: taskKeys.detail(id ?? ""),
    queryFn: ({ signal }) => api.get<Task>(`/api/tasks/${enc(id ?? "")}`, { signal }),
    enabled: enabled && Boolean(id),
    meta: { silent: true },
  });
}

/** GET /api/tasks/calendar?from&to (Riyadh days, inclusive). */
export function useTaskCalendar(from: string, to: string, assignee?: string, includeDone = true) {
  return useQuery({
    queryKey: taskKeys.calendar(from, to, assignee, includeDone),
    queryFn: ({ signal }) =>
      api.get<Calendar>("/api/tasks/calendar", {
        query: { from, to, assignee_user_id: assignee, include_done: includeDone },
        signal,
      }),
    placeholderData: keepPreviousData,
  });
}

function useTaskWrite<TVars, TOut>(fn: (v: TVars) => Promise<TOut>, silent = false) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    meta: { silent },
    onSuccess: () => invalidateCrm(qc, "tasks", "today", "companies", "activities"),
  });
}

export const useCreateTask = () => useTaskWrite((body: TaskCreate) => api.post<Task>("/api/tasks", body), true);

export const useUpdateTask = () =>
  useTaskWrite(({ id, ...body }: TaskPatch & { id: string }) => api.patch<Task>(`/api/tasks/${enc(id)}`, body), true);

export const useDeleteTask = () => useTaskWrite((id: string) => api.delete<void>(`/api/tasks/${enc(id)}`));

export const useCompleteTask = () =>
  useTaskWrite((id: string) => api.post<TaskComplete>(`/api/tasks/${enc(id)}/complete`));

export const useReopenTask = () => useTaskWrite((id: string) => api.post<Task>(`/api/tasks/${enc(id)}/reopen`));

export const useSnoozeTask = () =>
  useTaskWrite(({ id, until }: { id: string; until: string }) => api.post<Task>(`/api/tasks/${enc(id)}/snooze`, { until }));

export const useAssignTask = () =>
  useTaskWrite(({ id, user_id }: { id: string; user_id: string | null }) =>
    api.post<Task>(`/api/tasks/${enc(id)}/assign`, { user_id }),
  );

/** PATCH status → cancelled (the API records a `task.cancel` audit entry). Errors toast. */
export const useCancelTask = () =>
  useTaskWrite((id: string) => api.patch<Task>(`/api/tasks/${enc(id)}`, { status: "cancelled" } satisfies TaskPatch));

export const TASKS_ICS_URL = "/api/tasks/calendar.ics";

/** ICS download link, optionally for one assignee (GET /api/tasks/calendar.ics?assignee_user_id=). */
export function tasksIcsUrl(assigneeUserId?: string | null): string {
  return assigneeUserId ? `${TASKS_ICS_URL}?assignee_user_id=${enc(assigneeUserId)}` : TASKS_ICS_URL;
}
