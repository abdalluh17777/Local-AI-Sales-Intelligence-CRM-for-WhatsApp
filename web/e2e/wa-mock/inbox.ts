// Inbox mock: conversations, thread with cursor paging, send (409 opted_out, warnings), read/assign/state/attach,
// attachments upload, and the CRM reads the side panel and pickers need (company, contacts, deals, tasks, search,
// and the campaign audience picker: company list, facets, brief rows, tags).

import { nextId, nowIso, paginate, sortItems, str, waVerified, type Ctx, type Handler, type Rec } from "./core";
import { message } from "./state";

/** The company list filters of the API (`app.services.companies.filter_companies`) over the mock companies; `one` /
 *  `all` read a scalar / list parameter, from the query string (GET) or the body (POST /api/companies/brief). */
function filterCompanies(
  ctx: Ctx,
  one: (k: string) => string | null,
  all: (k: string) => string[],
  archived: boolean | null,
  ids: string[] | null,
): Rec[] {
  const { wa } = ctx;
  let items = wa.companies;
  if (ids) items = items.filter((c) => ids.includes(str(c.id)));
  const q = one("q");
  if (q) items = items.filter((c) => str(c.name).includes(q) || str(c.city).includes(q));
  const classes = all("audit_class");
  if (classes.length) items = items.filter((c) => classes.includes(str(c.audit_class)));
  const cities = all("city");
  if (cities.length) items = items.filter((c) => cities.includes(str(c.city)));
  const stages = all("lifecycle_stage");
  if (stages.length) items = items.filter((c) => stages.includes(str(c.lifecycle_stage)));
  const owner = one("owner_user_id");
  if (owner) items = items.filter((c) => c.owner_user_id === owner);
  const verified = one("has_verified_mobile");
  if (verified !== null) {
    const has = (id: unknown) =>
      wa.contacts.some((p) => p.company_id === id && ((p.channels as Rec[]) ?? []).some((ch) => waVerified(ch)));
    items = items.filter((c) => has(c.id) === (verified === "true"));
  }
  const minScore = one("min_score");
  if (minScore) items = items.filter((c) => Number(c.fit_score ?? 0) >= Number(minScore));
  if (archived !== null) items = items.filter((c) => Boolean(c.is_archived) === archived);
  return items;
}

const briefOf = (c: Rec): Rec => ({
  id: c.id,
  name: c.name,
  city: c.city ?? null,
  audit_class: c.audit_class ?? null,
  fit_score: c.fit_score ?? null,
  lifecycle_stage: c.lifecycle_stage,
  is_archived: Boolean(c.is_archived),
  last_contact_at: null,
});

function conversationOut(ctx: Ctx, c: Rec): Rec {
  const msgs = ctx.wa.messages.filter((m) => m.conversation_id === c.id);
  const last = msgs[msgs.length - 1];
  return last
    ? { ...c, last_message: { id: last.id, body: last.body, direction: last.direction, status: last.status, occurred_at: last.occurred_at } }
    : c;
}

function filterConversations(ctx: Ctx): Rec[] {
  let items = ctx.wa.conversations;
  const state = ctx.qa("state");
  if (state.length) items = items.filter((c) => state.includes(str(c.state)));
  const account = ctx.q("account_id");
  if (account) items = items.filter((c) => c.wa_account_id === account);
  const assigned = ctx.q("assigned_user_id");
  if (assigned) items = items.filter((c) => c.assigned_user_id === (assigned === "me" ? ctx.api.state.user.id : assigned));
  if (ctx.q("unread") === "1" || ctx.q("unread") === "true") items = items.filter((c) => Number(c.unread_count) > 0);
  const intent = ctx.qa("intent");
  if (intent.length) items = items.filter((c) => intent.includes(str(c.intent)));
  const unknown = ctx.q("unknown");
  if (unknown === "1" || unknown === "true") items = items.filter((c) => c.is_unknown);
  const company = ctx.q("company_id");
  if (company) items = items.filter((c) => c.company_id === company);
  const q = ctx.q("q");
  if (q) {
    items = items.filter(
      (c) =>
        str(c.company_name).includes(q) ||
        str(c.contact_name).includes(q) ||
        str(c.push_name).includes(q) ||
        str(c.phone).includes(q) ||
        ctx.wa.messages.some((m) => m.conversation_id === c.id && str(m.body).includes(q)),
    );
  }
  return sortItems(items, "-last_activity_at");
}

export const handleInbox: Handler = async (ctx) => {
  const { wa, method, body } = ctx;

  if (ctx.path === "/api/conversations" && method === "GET") {
    const page = paginate(ctx, filterConversations(ctx), 30);
    return ctx.reply(200, { ...page, items: page.items.map((c) => conversationOut(ctx, c)) });
  }
  if (ctx.path === "/api/conversations/unknown" && method === "GET") {
    const items = sortItems(wa.conversations.filter((c) => c.is_unknown), "-last_activity_at");
    return ctx.reply(200, paginate(ctx, items.map((c) => conversationOut(ctx, c)), 30));
  }

  const action = ctx.match(/^\/api\/conversations\/([^/]+)\/(messages|read|assign|attach|state|opt-out|release-hold)$/);
  if (action && method === "POST") {
    const conv = wa.conversations.find((c) => c.id === action[0]);
    if (!conv) return ctx.fail(404, "not_found", "المحادثة غير موجودة");
    const what = action[1];
    if (what === "opt-out") {
      if (body.confirm !== true) return ctx.fail(422, "confirm_required", "أكّد إلغاء الاشتراك");
      if (conv.state === "opted_out") return ctx.fail(409, "opted_out", "ألغى العميل الاشتراك مسبقاً");
      Object.assign(conv, { state: "opted_out", needs_attention: false, intent: "opt_out" });
      delete wa.holds[str(conv.id)];
      wa.optedOut.add(str(conv.id));
      return ctx.reply(200, conversationOut(ctx, conv));
    }
    if (what === "release-hold") {
      const hold = wa.holds[str(conv.id)];
      if (!hold) return ctx.fail(409, "no_hold", "لا يوجد طلب معلّق في هذه المحادثة");
      delete wa.holds[str(conv.id)];
      Object.assign(conv, { needs_attention: false, intent: null });
      const n = Number(hold.held_sends ?? 0);
      const resume = body.resume === true;
      return ctx.reply(200, {
        conversation: conversationOut(ctx, conv),
        released: resume ? n : 0,
        cancelled: resume ? 0 : n,
        resumed_enrollments: resume ? 1 : 0,
        stopped: resume ? 0 : 1,
      });
    }
    if (what === "messages") {
      if (wa.sendGate) await wa.sendGate.wait;
      if (conv.state === "opted_out" || wa.optedOut.has(str(conv.id))) {
        return ctx.fail(409, "opted_out", "ألغى العميل الاشتراك؛ لا يمكن إرسال رسائل إليه", { conversation_id: conv.id });
      }
      if (!str(body.text).trim() && !body.attachment_id) return ctx.fail(422, "validation_error", "اكتب رسالة أو أرفق ملفاً");
      const att = body.attachment_id ? wa.attachments.find((a) => a.id === body.attachment_id) : null;
      const m = message(nextId("m"), str(conv.id), {
        body: body.text ?? (att ? att.file_name : null),
        status: "sent",
        sent_by_user_id: ctx.api.state.user.id,
        occurred_at: nowIso(),
        quoted_wa_message_id: body.quoted_wa_message_id ?? null,
        media_kind: att ? (str(att.mime).startsWith("image/") ? "image" : "document") : null,
        media_mime: att?.mime ?? null,
        media_path: att ? `E:\\attachments\\${str(att.file_name)}` : null,
      });
      wa.messages.push(m);
      conv.state = conv.state === "replied" ? "engaged" : conv.state;
      conv.last_outbound_at = m.occurred_at;
      conv.last_activity_at = m.occurred_at;
      return ctx.reply(201, { message: m, warnings: wa.sendWarnings });
    }
    if (what === "read") {
      conv.unread_count = 0;
      return ctx.reply(200, { conversation_id: conv.id, unread_count: 0, warnings: [] });
    }
    if (what === "assign") {
      conv.assigned_user_id = body.user_id ?? null;
      return ctx.reply(200, conversationOut(ctx, conv));
    }
    if (what === "state") {
      conv.state = body.state;
      return ctx.reply(200, conversationOut(ctx, conv));
    }
    if (what === "attach") {
      const company = wa.companies.find((c) => c.id === body.company_id);
      if (!company) return ctx.fail(404, "not_found", "الشركة غير موجودة");
      let contact = body.contact_id ? wa.contacts.find((c) => c.id === body.contact_id) : null;
      if (!contact) {
        contact = {
          id: nextId("ct"),
          company_id: company.id,
          full_name: str(body.contact_name || conv.push_name || "جهة اتصال واتساب"),
          role: null,
          is_decision_maker: false,
          consent_status: "unknown",
          channels: [],
          created_at: nowIso(),
          updated_at: nowIso(),
        };
        wa.contacts.push(contact);
      }
      Object.assign(conv, {
        company_id: company.id,
        company_name: company.name,
        contact_id: contact.id,
        contact_name: contact.full_name,
        is_unknown: false,
      });
      return ctx.reply(200, conversationOut(ctx, conv));
    }
  }

  const one = ctx.match(/^\/api\/conversations\/([^/]+)$/);
  if (one && method === "GET") {
    const conv = wa.conversations.find((c) => c.id === one[0]);
    if (!conv) return ctx.fail(404, "not_found", "المحادثة غير موجودة");
    const limit = Number(ctx.q("limit") ?? 50);
    const before = ctx.q("before");
    let msgs = wa.messages.filter((m) => m.conversation_id === conv.id);
    if (before) {
      const idx = msgs.findIndex((m) => m.id === before);
      msgs = idx >= 0 ? msgs.slice(0, idx) : msgs;
    }
    const page = msgs.slice(Math.max(0, msgs.length - limit));
    const hasMore = msgs.length > page.length;
    const company = wa.companies.find((c) => c.id === conv.company_id) ?? null;
    const contact = wa.contacts.find((c) => c.id === conv.contact_id) ?? null;
    return ctx.reply(200, {
      conversation: conversationOut(ctx, conv),
      company,
      contact,
      channel: null,
      hold: wa.holds[str(conv.id)] ?? null,
      messages: page,
      has_more: hasMore,
      next_before: hasMore ? (page[0]?.id ?? null) : null,
    });
  }

  // --- attachments (multipart upload) ---
  if (ctx.path === "/api/attachments" && method === "POST") {
    const name = /filename="([^"]+)"/.exec(ctx.raw)?.[1] ?? "file.bin";
    const mime = /Content-Type: ([^\r\n]+)/.exec(ctx.raw.split("filename=")[1] ?? "")?.[1] ?? "application/octet-stream";
    const att = {
      id: nextId("a"),
      entity_type: "company",
      entity_id: "42",
      file_name: name,
      mime,
      size: 1234,
      sha256: null,
      stored_path: `company/42/${name}`,
      download_url: "",
      created_at: nowIso(),
      created_by: ctx.api.state.user.id,
    };
    wa.attachments.push(att);
    return ctx.reply(201, att);
  }

  // --- CRM reads for the side panel and pickers ---
  if (ctx.path === "/api/companies" && method === "GET") {
    const archived = ctx.q("is_archived") === "true";
    const items = filterCompanies(ctx, (k) => ctx.q(k), (k) => ctx.qa(k), archived, null);
    return ctx.reply(200, paginate(ctx, sortItems(items, ctx.q("sort") ?? "-updated_at")));
  }
  if (ctx.path === "/api/companies/facets" && method === "GET") {
    const counts = new Map<string, number>();
    for (const c of wa.companies) if (!c.is_archived) counts.set(str(c.city), (counts.get(str(c.city)) ?? 0) + 1);
    const cities = [...counts.entries()].sort((x, y) => y[1] - x[1]).map(([value, count]) => ({ value, count }));
    return ctx.reply(200, { cities, types: [], classes: [] });
  }
  if (ctx.path === "/api/companies/brief" && method === "POST") {
    const b = ctx.body;
    const list = (k: string) => (Array.isArray(b[k]) ? (b[k] as unknown[]).map(String) : []);
    const one = (k: string) => (b[k] === undefined || b[k] === null || b[k] === "" ? null : str(b[k]));
    const archived = b.is_archived === null ? null : b.is_archived === true;
    const ids = Array.isArray(b.ids) ? (b.ids as unknown[]).map(String) : null;
    const items = sortItems(filterCompanies(ctx, one, list, archived, ids), str(b.sort ?? "-fit_score"));
    return ctx.reply(200, { items: items.map(briefOf), total: items.length });
  }
  if (ctx.path === "/api/tags" && method === "GET") return ctx.reply(200, paginate(ctx, []));
  const company = ctx.match(/^\/api\/companies\/([^/]+)$/);
  if (company && method === "GET") {
    const c = wa.companies.find((x) => x.id === company[0]);
    if (!c) return ctx.fail(404, "not_found", "الشركة غير موجودة");
    return ctx.reply(200, { ...c, contacts: wa.contacts.filter((p) => p.company_id === c.id) });
  }
  if (ctx.path === "/api/contacts" && method === "GET") {
    const companyId = ctx.q("company_id");
    const items = companyId ? wa.contacts.filter((p) => p.company_id === companyId) : wa.contacts;
    return ctx.reply(200, paginate(ctx, items.map((p) => ({ ...p, company_name: wa.companies.find((c) => c.id === p.company_id)?.name ?? null }))));
  }
  if (ctx.path === "/api/deals" && method === "GET") {
    const companyId = ctx.q("company_id");
    const items = companyId ? wa.deals.filter((d) => d.company_id === companyId) : wa.deals;
    return ctx.reply(200, paginate(ctx, items));
  }
  if (ctx.path === "/api/tasks" && method === "GET") {
    const companyId = ctx.q("company_id");
    let items = companyId ? wa.tasks.filter((t) => t.company_id === companyId) : wa.tasks;
    const status = ctx.qa("status");
    if (status.length) items = items.filter((t) => status.includes(str(t.status)));
    return ctx.reply(200, paginate(ctx, items));
  }
  if (ctx.path === "/api/search" && method === "GET") {
    const q = ctx.q("q") ?? "";
    const kinds = ctx.q("kinds") ?? "companies,contacts,messages";
    if (!kinds.includes("companies") || kinds.includes("messages")) return false; // the palette keeps the base mock
    const companies = wa.companies
      .filter((c) => str(c.name).includes(q) || str(c.city).includes(q))
      .map((c) => ({ id: c.id, name: c.name, city: c.city, audit_class: c.audit_class, is_archived: false }));
    return ctx.reply(200, { companies, contacts: [], messages: [] });
  }
  return false;
};
