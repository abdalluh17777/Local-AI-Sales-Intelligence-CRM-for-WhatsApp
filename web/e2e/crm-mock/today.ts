// GET /api/today (lanes + KPIs), GET /api/today/inbox (404 unless provided), GET /api/ai/digest (503 unless
// provided).

import type { Handler } from "./core";
import type { Rec } from "./state";
import { riyadhDay } from "./tasks";

export const handleToday: Handler = async (ctx) => {
  const { crm, method, path } = ctx;
  if (path === "/api/today" && method === "GET") {
    const now = Date.now();
    const today = riyadhDay(new Date().toISOString());
    const open = crm.tasks.filter((t) => t.status === "open" && t.due_at);
    const overdue = open.filter((t) => new Date(String(t.due_at)).getTime() < now);
    // The real API uses "due before the end of the Riyadh day"; the mock uses the next 24 hours so tests do not depend on the clock.
    const due = open.filter((t) => {
      const at = new Date(String(t.due_at)).getTime();
      return at >= now && at <= now + 86400_000;
    });
    overdue.forEach((t) => (t.is_overdue = true));
    const contacted = new Set(crm.tasks.map((t) => t.company_id));
    const newToContact = crm.companies
      .filter(
        (c) =>
          !c.is_archived &&
          c.lifecycle_stage === "lead" &&
          (c.audit_class === "A1" || c.audit_class === "A2") &&
          !contacted.has(c.id),
      )
      .slice(0, 5)
      .map((c, i) => ({
        company_id: c.id,
        name: c.name,
        audit_class: c.audit_class,
        fit_score: c.fit_score,
        city: c.city,
        best_channel: {
          channel_id: `bc${i}`,
          contact_id: `bp${i}`,
          value_e164: `+96655000000${i}`,
          kind: "mobile",
          wa_exists: i % 2 === 0 ? true : null,
        },
      }));
    return ctx.reply(200, {
      date: today,
      shift: ctx.api.state.shift,
      kpis: {
        due_tasks: due.length,
        overdue_tasks: overdue.length,
        new_to_contact: newToContact.length,
        companies_total: crm.companies.length,
        deals_open: crm.deals.length,
        deals_value_open_sar: crm.deals.reduce((a, d: Rec) => a + Number(d.value_sar ?? 0), 0),
      },
      lanes: { due_tasks: due, overdue, new_to_contact: newToContact },
    });
  }
  if (path === "/api/today/inbox" && method === "GET") {
    return crm.todayInbox ? ctx.reply(200, crm.todayInbox) : ctx.fail(404, "not_found", "غير موجود");
  }
  if (path === "/api/ai/digest" && method === "GET") {
    if (crm.digest === null) return ctx.fail(503, "ai_unavailable", "الذكاء الاصطناعي غير متاح الآن");
    return ctx.reply(200, {
      day: riyadhDay(new Date().toISOString()),
      digest_md: crm.digest,
      cached: true,
      flags: [],
      job: { id: "j9", kind: "daily_digest", status: "done" },
    });
  }
  return false;
};
