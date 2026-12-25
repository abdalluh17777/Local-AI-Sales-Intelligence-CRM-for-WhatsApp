// Values of the task drawer form ↔ API bodies. Times are edited as Riyadh wall-clock values
// ("YYYY-MM-DDTHH:mm" in <input type="datetime-local">) and sent as UTC instants.

import { fromRiyadhInput, toRiyadhInput } from "@/features/shared-crm/format";
import type { Task, TaskCreate, TaskKind, TaskPriority, TaskRecurrence } from "@/features/shared-crm/types";
import { RECURRENCES, TASK_KINDS, TASK_PRIORITIES } from "@/features/tasks/helpers";

export interface TaskFormValues {
  title: string;
  description: string;
  due: string;
  reminder: string;
  priority: TaskPriority;
  kind: TaskKind;
  recurrence: TaskRecurrence | null;
  company_id: string | null;
  company_name: string | null;
  contact_id: string | null;
  contact_name: string | null;
  deal_id: string | null;
  deal_title: string | null;
  assignee_user_id: string | null;
  assignee_name: string | null;
}

/** Prefilled values for the drawer (`defaults` of TaskDrawer), plus labels for the pickers. */
export type TaskDefaults = Partial<TaskCreate> & {
  company_name?: string | null;
  contact_name?: string | null;
  deal_title?: string | null;
};

const asPriority = (v: string | null | undefined): TaskPriority =>
  TASK_PRIORITIES.find((p) => p === v) ?? "medium";
const asKind = (v: string | null | undefined): TaskKind => TASK_KINDS.find((k) => k === v) ?? "other";
const asRecurrence = (v: string | null | undefined): TaskRecurrence | null => RECURRENCES.find((r) => r === v) ?? null;

/** New task: the defaults given by the caller; the assignee defaults to the current user. */
export function valuesFromDefaults(
  defaults: TaskDefaults | undefined,
  me: { id: string; name: string } | null,
): TaskFormValues {
  const d = defaults ?? {};
  const assignee = d.assignee_user_id === undefined ? (me?.id ?? null) : d.assignee_user_id;
  return {
    title: d.title ?? "",
    description: d.description ?? "",
    due: toRiyadhInput(d.due_at),
    reminder: toRiyadhInput(d.reminder_at),
    priority: asPriority(d.priority),
    kind: asKind(d.kind),
    recurrence: asRecurrence(d.recurrence_rule),
    company_id: d.company_id ?? null,
    company_name: d.company_name ?? null,
    contact_id: d.contact_id ?? null,
    contact_name: d.contact_name ?? null,
    deal_id: d.deal_id ?? null,
    deal_title: d.deal_title ?? null,
    assignee_user_id: assignee,
    assignee_name: assignee && me && assignee === me.id ? me.name : null,
  };
}

export function valuesFromTask(task: Task): TaskFormValues {
  return {
    title: task.title,
    description: task.description ?? "",
    due: toRiyadhInput(task.due_at),
    reminder: toRiyadhInput(task.reminder_at),
    priority: asPriority(task.priority),
    kind: asKind(task.kind),
    recurrence: asRecurrence(task.recurrence_rule),
    company_id: task.company_id,
    company_name: task.company_name ?? null,
    contact_id: task.contact_id,
    contact_name: task.contact_name ?? null,
    deal_id: task.deal_id,
    deal_title: null,
    assignee_user_id: task.assignee_user_id,
    assignee_name: task.assignee_name ?? null,
  };
}

/** Body for POST /api/tasks and PATCH /api/tasks/{id} (every field sent, so clearing one clears it). */
export function bodyFromValues(v: TaskFormValues): TaskCreate {
  return {
    title: v.title.trim(),
    description: v.description.trim() || null,
    due_at: fromRiyadhInput(v.due),
    reminder_at: fromRiyadhInput(v.reminder),
    priority: v.priority,
    kind: v.kind,
    recurrence_rule: v.recurrence,
    company_id: v.company_id,
    contact_id: v.contact_id,
    deal_id: v.deal_id,
    assignee_user_id: v.assignee_user_id,
  };
}

/** True when the reminder is set after the due time (allowed, but worth a hint). */
export function reminderAfterDue(v: Pick<TaskFormValues, "due" | "reminder">): boolean {
  const due = fromRiyadhInput(v.due);
  const reminder = fromRiyadhInput(v.reminder);
  return Boolean(due && reminder && reminder > due);
}
