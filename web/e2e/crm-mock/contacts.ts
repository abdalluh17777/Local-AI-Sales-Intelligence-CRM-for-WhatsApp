// Contacts, channels (with mock Saudi normalisation), WhatsApp verify / bulk check, AI contact extraction.

import { nextId, normalizeChannel, nowIso, paginate, sortItems, str, type Handler } from "./core";
import type { CrmState, Rec } from "./state";

function channelsOf(p: Rec): Rec[] {
  return (p.channels as Rec[] | undefined) ?? [];
}

export function makeChannel(crm: CrmState, contactId: string, input: Rec): Rec {
  const n = normalizeChannel(str(input.value_raw), (input.kind as string | null) ?? null);
  return {
    id: nextId(crm, "ch"),
    contact_id: contactId,
    kind: n.kind,
    value_raw: input.value_raw,
    value_e164: n.e164,
    value_normalized: n.normalized,
    is_primary: Boolean(input.is_primary),
    wa_jid: null,
    wa_checked_at: null,
    wa_exists: null,
    wa_business_name: null,
    source: input.source ?? "manual",
    confidence: input.confidence ?? null,
    created_at: nowIso(),
  };
}

function companyName(crm: CrmState, id: unknown): string | null {
  return (crm.companies.find((c) => c.id === id)?.name as string | undefined) ?? null;
}

export const handleContacts: Handler = async (ctx) => {
  const { crm, method, path, body } = ctx;

  if (path === "/api/contacts" && method === "GET") {
    let items = crm.contacts;
    const q = ctx.q("q");
    if (q)
      items = items.filter(
        (p) => String(p.full_name).includes(q) || channelsOf(p).some((c) => String(c.value_raw).includes(q)),
      );
    const companyId = ctx.q("company_id");
    if (companyId) items = items.filter((p) => p.company_id === companyId);
    const dm = ctx.q("is_decision_maker");
    if (dm !== null) items = items.filter((p) => Boolean(p.is_decision_maker) === (dm === "true"));
    const consent = ctx.qa("consent_status");
    if (consent.length) items = items.filter((p) => consent.includes(String(p.consent_status)));
    const wa = ctx.q("has_whatsapp");
    if (wa !== null) items = items.filter((p) => channelsOf(p).some((c) => c.wa_exists === true) === (wa === "true"));
    return ctx.reply(200, paginate(ctx, sortItems(items, ctx.q("sort"))));
  }
  if (path === "/api/contacts" && method === "POST") {
    if (!body.full_name) return ctx.fail(422, "validation_error", "الاسم مطلوب");
    const id = nextId(crm, "p");
    const contact: Rec = {
      id,
      company_id: body.company_id ?? null,
      company_name: companyName(crm, body.company_id),
      full_name: body.full_name,
      role: body.role ?? null,
      is_decision_maker: Boolean(body.is_decision_maker),
      preferred_language: body.preferred_language ?? null,
      preferred_channel: body.preferred_channel ?? null,
      preferred_time: body.preferred_time ?? null,
      consent_status: body.consent_status ?? "unknown",
      opted_out_at: null,
      notes: body.notes ?? null,
      channels: [],
      tags: [],
      created_at: nowIso(),
      updated_at: nowIso(),
      created_by: "1",
      updated_by: "1",
    };
    contact.channels = ((body.channels as Rec[] | undefined) ?? []).map((ch, i) =>
      makeChannel(crm, id, { ...ch, is_primary: ch.is_primary ?? i === 0 }),
    );
    crm.contacts.push(contact);
    return ctx.reply(201, contact);
  }

  const verifyMatch = /^\/api\/contacts\/([^/]+)\/channels\/([^/]+)\/verify$/.exec(path);
  if (verifyMatch && method === "POST") {
    if (crm.wa === "unavailable") return ctx.fail(503, "gateway_unavailable", "بوابة واتساب غير متاحة");
    const p = crm.contacts.find((x) => x.id === verifyMatch[1]);
    const ch = p ? channelsOf(p).find((c) => c.id === verifyMatch[2]) : undefined;
    if (!p || !ch) return ctx.fail(404, "not_found", "القناة غير موجودة");
    const exists = crm.waResults[String(ch.id)] ?? true;
    Object.assign(ch, { wa_exists: exists, wa_checked_at: nowIso(), wa_business_name: exists ? "حساب أعمال" : null });
    return ctx.reply(200, {
      channel_id: ch.id,
      contact_id: p.id,
      phone: ch.value_e164,
      exists,
      jid: null,
      business_name: exists ? "حساب أعمال" : null,
      error: null,
    });
  }
  if (path === "/api/wa/check" && method === "POST") {
    if (crm.wa === "unavailable") return ctx.fail(503, "gateway_unavailable", "بوابة واتساب غير متاحة");
    const ids = (body.channel_ids as string[]) ?? [];
    const results = ids.map((cid) => {
      const exists = crm.waResults[cid] ?? true;
      for (const p of crm.contacts)
        for (const ch of channelsOf(p))
          if (ch.id === cid) Object.assign(ch, { wa_exists: exists, wa_checked_at: nowIso() });
      return { channel_id: cid, exists };
    });
    return ctx.reply(200, {
      account_id: "wa1",
      results,
      checked: results.length,
      exists: results.filter((r) => r.exists).length,
      not_exists: results.filter((r) => !r.exists).length,
      errors: 0,
    });
  }
  if (path === "/api/ai/extract-contacts" && method === "POST") {
    if (crm.ai === "unavailable") return ctx.fail(503, "ai_unavailable", "الذكاء الاصطناعي غير متاح الآن");
    return ctx.reply(200, {
      job: { id: "j1", kind: "contact_extract", status: "done" },
      output: { contacts: crm.ai, flags: [] },
      flags: [],
      suggestions: [],
    });
  }

  const chMatch = /^\/api\/contacts\/([^/]+)\/channels(?:\/([^/]+))?$/.exec(path);
  if (chMatch) {
    const p = crm.contacts.find((x) => x.id === chMatch[1]);
    if (!p) return ctx.fail(404, "not_found", "جهة الاتصال غير موجودة");
    const list = channelsOf(p);
    if (!chMatch[2] && method === "POST") {
      if (!str(body.value_raw).trim()) return ctx.fail(422, "validation_error", "القيمة مطلوبة");
      const ch = makeChannel(crm, String(p.id), { ...body, is_primary: body.is_primary ?? list.length === 0 });
      if (ch.is_primary) list.forEach((c) => (c.is_primary = false));
      p.channels = [...list, ch];
      return ctx.reply(201, p);
    }
    const ch = list.find((c) => c.id === chMatch[2]);
    if (!ch) return ctx.fail(404, "not_found", "القناة غير موجودة");
    if (method === "PATCH") {
      if (body.is_primary) list.forEach((c) => (c.is_primary = false));
      Object.assign(ch, body);
      return ctx.reply(200, ch);
    }
    if (method === "DELETE") {
      p.channels = list.filter((c) => c !== ch);
      return ctx.reply(204);
    }
  }
  const optMatch = /^\/api\/contacts\/([^/]+)\/opt-out$/.exec(path);
  if (optMatch && method === "POST") {
    const p = crm.contacts.find((x) => x.id === optMatch[1]);
    if (!p) return ctx.fail(404, "not_found", "جهة الاتصال غير موجودة");
    Object.assign(p, { consent_status: "opted_out", opted_out_at: nowIso() });
    return ctx.reply(200, p);
  }
  const cvMatch = /^\/api\/contacts\/([^/]+)\/custom-values$/.exec(path);
  if (cvMatch) return ctx.reply(200, {});
  const pMatch = /^\/api\/contacts\/([^/]+)$/.exec(path);
  if (pMatch) {
    const p = crm.contacts.find((x) => x.id === pMatch[1]);
    if (!p) return ctx.fail(404, "not_found", "جهة الاتصال غير موجودة");
    if (method === "GET") return ctx.reply(200, p);
    if (method === "PATCH") {
      Object.assign(p, body, { updated_at: nowIso() });
      if ("company_id" in body) p.company_name = companyName(crm, body.company_id);
      return ctx.reply(200, p);
    }
    if (method === "DELETE") {
      crm.contacts = crm.contacts.filter((x) => x !== p);
      return ctx.reply(204);
    }
  }
  return false;
};
