// Tasks (CRUD, complete/reopen/snooze/assign, calendar, ICS). Timeline/attachments: timeline.ts.

import { nextId, nowIso, paginate, sortItems, str, type Handler } from "./core";
import type { CrmState, Rec } from "./state";

/** Riyadh calendar day (UTC+3, no DST) of an ISO instant. */
export function riyadhDay(iso: string): string {
  return new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(0, 10);
}

function refreshTask(crm: CrmState, t: Rec) {
  t.is_overdue = t.status === "open" && Boolean(t.due_at) && new Date(String(t.due_at)).getTime() < Date.now();
  t.company_name = crm.companies.find((c) => c.id === t.company_id)?.name ?? null;
  t.contact_name = crm.contacts.find((c) => c.id === t.contact_id)?.full_name ?? null;
  t.assignee_name = t.assignee_user_id === "1" ? "عبدالله" : t.assignee_user_id === "2" ? "سارة" : null;
}

export function createTask(crm: CrmState, body: Rec): Rec {
  const t: Rec = {
    id: nextId(crm, "k"),
    title: body.title,
    description: body.description ?? null,
    due_at: body.due_at ?? null,
    priority: body.priority ?? "medium",
    status: "open",
    kind: body.kind ?? "other",
    company_id: body.company_id ?? null,
    contact_id: body.contact_id ?? null,
    deal_id: body.deal_id ?? null,
    assignee_user_id: body.assignee_user_id ?? "1",
    completed_at: null,
    reminder_at: body.reminder_at ?? null,
    recurrence_rule: body.recurrence_rule ?? null,
    created_at: nowIso(),
    updated_at: nowIso(),
    created_by: "1",
  };
  refreshTask(crm, t);
  crm.tasks.push(t);
  return t;
}

export const handleTasks: Handler = async (ctx) => {
  const { crm, method, path, body } = ctx;

  if (path === "/api/tasks/calendar.ics") return ctx.reply(200, "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", "text/calendar");
  if (path === "/api/tasks/calendar" && method === "GET") {
    const from = ctx.q("from") ?? riyadhDay(nowIso());
    const to = ctx.q("to") ?? from;
    const includeDone = ctx.q("include_done") !== "false";
    crm.tasks.forEach((t) => refreshTask(crm, t));
    const days: Rec[] = [];
    for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d = new Date(d.getTime() + 86400_000)) {
      const key = d.toISOString().slice(0, 10);
      days.push({
        date: key,
        // As the API: open tasks, plus done ones with include_done; cancelled tasks never appear.
        tasks: crm.tasks.filter(
          (t) => t.due_at && riyadhDay(str(t.due_at)) === key && (t.status === "open" || (includeDone && t.status === "done")),
        ),
      });
    }
    return ctx.reply(200, { from, to, days });
  }
  if (path === "/api/tasks" && method === "GET") {
    crm.tasks.forEach((t) => refreshTask(crm, t));
    let items = crm.tasks;
    const status = ctx.qa("status");
    if (status.length) items = items.filter((t) => status.includes(String(t.status)));
    const kinds = ctx.qa("kind");
    if (kinds.length) items = items.filter((t) => kinds.includes(String(t.kind)));
    for (const key of ["assignee_user_id", "company_id", "contact_id", "deal_id"]) {
      const v = ctx.q(key);
      if (v) items = items.filter((t) => t[key] === v);
    }
    if (ctx.q("overdue") === "true") items = items.filter((t) => t.is_overdue);
    const q = ctx.q("q");
    if (q) items = items.filter((t) => String(t.title).includes(q));
    return ctx.reply(200, paginate(ctx, sortItems(items, ctx.q("sort") ?? "due_at")));
  }
  if (path === "/api/tasks" && method === "POST") {
    if (!body.title) return ctx.fail(422, "validation_error", "العنوان مطلوب");
    return ctx.reply(201, createTask(crm, body));
  }
  const action = /^\/api\/tasks\/([^/]+)\/(complete|reopen|snooze|assign)$/.exec(path);
  if (action && method === "POST") {
    const t = crm.tasks.find((x) => x.id === action[1]);
    if (!t) return ctx.fail(404, "not_found", "المهمة غير موجودة");
    if (action[2] === "complete") {
      t.status = "done";
      t.completed_at = nowIso();
      refreshTask(crm, t);
      return ctx.reply(200, { task: t, next_task: null });
    }
    if (action[2] === "reopen") {
      t.status = "open";
      t.completed_at = null;
    }
    if (action[2] === "snooze") {
      // As the API: only open tasks; the reminder moves to `until`, the due time too when it was earlier.
      if (t.status !== "open") return ctx.fail(409, "task_not_open", "لا يمكن تأجيل مهمة غير مفتوحة");
      t.reminder_at = body.until;
      if (!t.due_at || new Date(str(t.due_at)) < new Date(str(body.until))) t.due_at = body.until;
    }
    if (action[2] === "assign") t.assignee_user_id = body.user_id ?? null;
    refreshTask(crm, t);
    return ctx.reply(200, t);
  }
  const tMatch = /^\/api\/tasks\/([^/]+)$/.exec(path);
  if (tMatch) {
    const t = crm.tasks.find((x) => x.id === tMatch[1]);
    if (!t) return ctx.fail(404, "not_found", "المهمة غير موجودة");
    if (method === "PATCH") {
      const { status, ...changes } = body;
      Object.assign(t, changes, { updated_at: nowIso() });
      // Status changes behave like /complete, /reopen and the cancel branch of the API.
      if (status === "done" && t.status !== "done") Object.assign(t, { status, completed_at: nowIso() });
      else if (status === "open") Object.assign(t, { status, completed_at: null });
      else if (status === "cancelled") t.status = status;
    }
    if (method === "DELETE") {
      crm.tasks = crm.tasks.filter((x) => x !== t);
      return ctx.reply(204);
    }
    refreshTask(crm, t);
    return ctx.reply(200, t);
  }

  return false;
};
