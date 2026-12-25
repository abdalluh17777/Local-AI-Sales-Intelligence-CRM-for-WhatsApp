// Templates mock: list/CRUD, validate, preview on a real company, variants. Used by the templates editor and, read
// only, by the campaign wizard, sequences builder and the inbox quick replies.

import { hasLink, nextId, nowIso, paginate, placeholdersOf, str, variablesOf, type Ctx, type Handler, type Rec } from "./core";
import { template } from "./state";

const KNOWN = /^(company\.(name|city|type|audit_class|fit_score|website)|contact\.(full_name|first_name|role|honorific)|research\[.+\]|sender\.(company|sender_name|signature)|ai_hook)$/;

/** Validation like app.campaigns.render.validate_template (simplified): braces, unknown variables, links. */
export function validateBody(body: string): Rec {
  const errors: Rec[] = [];
  const open = (body.match(/\{\{/g) ?? []).length;
  const close = (body.match(/\}\}/g) ?? []).length;
  if (open !== close) errors.push({ code: "syntax", message_ar: "أقواس المتغيرات غير متوازنة", line: 1 });
  const ifs = (body.match(/\{%\s*if\b/g) ?? []).length;
  const endifs = (body.match(/\{%\s*endif\s*%\}/g) ?? []).length;
  if (ifs !== endifs) errors.push({ code: "syntax", message_ar: "كتلة {% if %} بدون {% endif %}", line: 1 });
  const variables = variablesOf(body);
  for (const v of variables) if (!KNOWN.test(v)) errors.push({ code: "unknown_variable", message_ar: `متغير غير معروف: ${v}`, variable: v });
  return { errors, placeholders: placeholdersOf(body), variables, has_link: hasLink(body) };
}

function firstName(name: string) {
  return name.split(/\s+/)[0] ?? name;
}

/** Mock render: spin takes the option chosen by the seed, variables from the company/contact, `if` tags removed. */
export function renderBody(ctx: Ctx, body: string, companyId: string, contactId: string | null, seed: unknown, aiHook: string | null): Rec {
  const company = ctx.wa.companies.find((c) => c.id === companyId);
  const contacts = ctx.wa.contacts.filter((c) => c.company_id === companyId);
  const contact = (contactId ? contacts.find((c) => c.id === contactId) : contacts.find((c) => c.is_decision_maker)) ?? contacts[0] ?? null;
  const n = Number(seed ?? 0) || 0;
  let text = body.replace(/\{([^{}|]+(?:\|[^{}|]+)+)\}/g, (_m, inner: string) => {
    const opts = inner.split("|");
    return opts[n % opts.length] ?? "";
  });
  const missing: string[] = [];
  const research = (company?.research_json ?? {}) as Rec;
  text = text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, v: string) => {
    let out = "";
    if (v === "company.name") out = str(company?.name);
    else if (v === "company.city") out = str(company?.city);
    else if (v === "contact.first_name") out = contact ? firstName(str(contact.full_name)) : "";
    else if (v === "contact.full_name") out = str(contact?.full_name);
    else if (v === "contact.role") out = str(contact?.role);
    else if (v === "contact.honorific") out = contact ? "الأستاذ" : "";
    else if (v === "sender.sender_name") out = "عبدالله";
    else if (v === "sender.company") out = "معمار";
    else if (v === "ai_hook") out = aiHook ?? "";
    else if (v.startsWith("research[")) out = str(research[v.slice(10, -2)]);
    if (!out) missing.push(v);
    return out;
  });
  text = text.replace(/\{%.*?%\}/g, "");
  return {
    text: missing.length ? null : text,
    missing_variables: missing,
    has_link: hasLink(text),
    length: text.length,
    errors: [],
    contact_id: contact?.id ?? null,
  };
}

function templateOut(t: Rec): Rec {
  const v = validateBody(str(t.body));
  return { ...t, placeholders: v.placeholders, variables: v.variables, has_link: v.has_link };
}

export const handleTemplates: Handler = async (ctx) => {
  const { wa, method, body } = ctx;

  if (ctx.path === "/api/templates/validate" && method === "POST") return ctx.reply(200, validateBody(str(body.body)));

  if (ctx.path === "/api/templates" && method === "GET") {
    let items = wa.templates;
    const purposes = ctx.qa("purpose").flatMap((p) => p.split(","));
    if (purposes.length) items = items.filter((t) => purposes.includes(str(t.purpose)));
    const active = ctx.q("is_active");
    if (active !== null) items = items.filter((t) => Boolean(t.is_active) === (active === "true"));
    const q = ctx.q("q");
    if (q) items = items.filter((t) => str(t.name).includes(q) || str(t.body).includes(q));
    return ctx.reply(200, paginate(ctx, items.map(templateOut)));
  }
  if (ctx.path === "/api/templates" && method === "POST") {
    const v = validateBody(str(body.body));
    if ((v.errors as Rec[]).length) return ctx.fail(422, "invalid_template", "القالب غير صالح", { errors: v.errors });
    const t = template(nextId("t"), str(body.name), str(body.purpose || "opening"), str(body.body), {
      audience_class: body.audience_class ?? null,
      is_active: body.is_active ?? true,
      requires_ai_hook: Boolean(body.requires_ai_hook),
      created_at: nowIso(),
      updated_at: nowIso(),
    });
    wa.templates.unshift(t);
    return ctx.reply(201, templateOut(t));
  }

  const preview = ctx.match(/^\/api\/templates\/([^/]+)\/preview$/);
  if (preview && method === "POST") {
    const t = wa.templates.find((x) => x.id === preview[0]);
    if (!t) return ctx.fail(404, "not_found", "القالب غير موجود");
    if (!body.company_id) return ctx.fail(422, "validation_error", "اختر شركة");
    const variant = body.variant_id ? (t.variants as Rec[]).find((v) => v.id === body.variant_id) : null;
    const src = str(body.body ?? variant?.body ?? t.body);
    return ctx.reply(200, { ...renderBody(ctx, src, str(body.company_id), (body.contact_id as string | null) ?? null, body.seed, (body.ai_hook as string | null) ?? null), variant_id: variant?.id ?? null });
  }

  const variants = ctx.match(/^\/api\/templates\/([^/]+)\/variants$/);
  if (variants && method === "POST") {
    const t = wa.templates.find((x) => x.id === variants[0]);
    if (!t) return ctx.fail(404, "not_found", "القالب غير موجود");
    const list = t.variants as Rec[];
    const v = {
      id: nextId("v"),
      template_id: t.id,
      label: body.label ?? String.fromCharCode(65 + list.length),
      body: str(body.body),
      weight: Number(body.weight ?? 1),
      placeholders: placeholdersOf(str(body.body)),
      has_link: hasLink(str(body.body)),
      stats: { sent: 0, replied: 0, reply_rate: null },
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    list.push(v);
    return ctx.reply(201, v);
  }
  const variant = ctx.match(/^\/api\/templates\/([^/]+)\/variants\/([^/]+)$/);
  if (variant) {
    const t = wa.templates.find((x) => x.id === variant[0]);
    const list = (t?.variants as Rec[] | undefined) ?? [];
    const v = list.find((x) => x.id === variant[1]);
    if (!t || !v) return ctx.fail(404, "not_found", "النسخة غير موجودة");
    if (method === "PATCH") {
      Object.assign(v, body, { updated_at: nowIso() });
      return ctx.reply(200, v);
    }
    if (method === "DELETE") {
      t.variants = list.filter((x) => x !== v);
      return ctx.reply(204);
    }
  }

  const one = ctx.match(/^\/api\/templates\/([^/]+)$/);
  if (one) {
    const t = wa.templates.find((x) => x.id === one[0]);
    if (!t) return ctx.fail(404, "not_found", "القالب غير موجود");
    if (method === "GET") return ctx.reply(200, templateOut(t));
    if (method === "PATCH") {
      if (typeof body.body === "string") {
        const v = validateBody(body.body);
        if ((v.errors as Rec[]).length) return ctx.fail(422, "invalid_template", "القالب غير صالح", { errors: v.errors });
      }
      Object.assign(t, body, { updated_at: nowIso() });
      return ctx.reply(200, templateOut(t));
    }
    if (method === "DELETE") {
      const inSequence = wa.sequencesArea.sequences.some((sq) => ((sq.steps as Rec[] | undefined) ?? []).some((st) => st.template_id === t.id));
      if (Number(t.sent_count) > 0 || inSequence) return ctx.fail(409, "template_in_use", "القالب مستخدم في حملة أو تسلسل");
      wa.templates = wa.templates.filter((x) => x !== t);
      return ctx.reply(204);
    }
  }
  return false;
};

