// Companies, tags, saved views, custom fields, duplicates/merge/bulk, exports, custom values, company memory,
// conversations per company.

import { audit, nextId, nowIso, paginate, sortItems, str, tagsOf, waVerified, type Ctx, type Handler } from "./core";
import type { CrmState, Rec } from "./state";

export function companyOut(crm: CrmState, c: Rec): Rec {
  return { ...c, tags: tagsOf(crm, "company", String(c.id)) };
}

function verifiedIds(crm: CrmState): Set<string> {
  const ids = new Set<string>();
  for (const p of crm.contacts)
    for (const ch of (p.channels as Rec[] | undefined) ?? [])
      if (waVerified(ch) && p.company_id) ids.add(str(p.company_id));
  return ids;
}

/** The company list filters of the API (`app.services.companies.filter_companies`); `one` / `all` read a scalar /
 *  list parameter from the query string (GET /api/companies) or the body (POST /api/companies/brief); `archived`
 *  null = active and archived; `ids` null = no id limit. */
function filterCompanyRecords(
  crm: CrmState,
  one: (k: string) => string | null,
  all: (k: string) => string[],
  archived: boolean | null,
  ids: string[] | null,
  sort: string,
): Rec[] {
  let items = crm.companies;
  if (ids) items = items.filter((c) => ids.includes(String(c.id)));
  const q = one("q");
  if (q) items = items.filter((c) => String(c.name).includes(q) || str(c.city).includes(q));
  const classes = all("audit_class");
  if (classes.length) items = items.filter((c) => classes.includes(String(c.audit_class)));
  const cities = all("city");
  if (cities.length) items = items.filter((c) => cities.includes(String(c.city)));
  const stages = all("lifecycle_stage");
  if (stages.length) items = items.filter((c) => stages.includes(String(c.lifecycle_stage)));
  const tags = all("tag");
  if (tags.length) {
    const tagIds = crm.tags
      .filter((t) => tags.includes(String(t.id)) || tags.includes(String(t.name)))
      .map((t) => t.id);
    items = items.filter((c) =>
      crm.entityTags.some((e) => e.entity_type === "company" && e.entity_id === c.id && tagIds.includes(e.tag_id)),
    );
  }
  const owner = one("owner_user_id");
  if (owner) items = items.filter((c) => c.owner_user_id === owner);
  const verified = one("has_verified_mobile");
  if (verified !== null) {
    const verifiedSet = verifiedIds(crm);
    items = items.filter((c) => (verified === "true" ? verifiedSet.has(String(c.id)) : !verifiedSet.has(String(c.id))));
  }
  if (archived !== null) items = items.filter((c) => Boolean(c.is_archived) === archived);
  const minScore = one("min_score");
  if (minScore) items = items.filter((c) => Number(c.fit_score ?? 0) >= Number(minScore));
  return sortItems(items, sort);
}

export function filterCompanies(ctx: Ctx): Rec[] {
  const archived = ctx.q("is_archived") === "true";
  return filterCompanyRecords(ctx.crm, (k) => ctx.q(k), (k) => ctx.qa(k), archived, null, ctx.q("sort") ?? "-updated_at");
}

/** POST /api/companies/brief: the same filters in the body, plus `ids` and `is_archived: null` (both). */
function companyBriefs(crm: CrmState, b: Rec): Rec {
  const list = (k: string) => (Array.isArray(b[k]) ? (b[k] as unknown[]).map(String) : []);
  const one = (k: string) => (b[k] === undefined || b[k] === null || b[k] === "" ? null : str(b[k]));
  const archived = b.is_archived === null ? null : b.is_archived === true;
  const ids = Array.isArray(b.ids) ? (b.ids as unknown[]).map(String) : null;
  const items = filterCompanyRecords(crm, one, list, archived, ids, str(b.sort ?? "-fit_score"));
  return {
    items: items.map((c) => ({
      id: c.id,
      name: c.name,
      city: c.city ?? null,
      audit_class: c.audit_class ?? null,
      fit_score: c.fit_score ?? null,
      lifecycle_stage: c.lifecycle_stage,
      is_archived: Boolean(c.is_archived),
      last_contact_at: null,
    })),
    total: items.length,
  };
}

/** GET /api/companies/facets: distinct cities / types / classes of the active companies, most companies first. */
function companyFacets(crm: CrmState): Rec {
  const facet = (key: string) => {
    const counts = new Map<string | null, number>();
    for (const c of crm.companies) {
      if (c.is_archived) continue;
      const v = c[key] === undefined || c[key] === null ? null : str(c[key]);
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    return [...counts.entries()].sort((x, y) => y[1] - x[1]).map(([value, count]) => ({ value, count }));
  };
  return { cities: facet("city"), types: facet("type"), classes: facet("audit_class") };
}

export const handleCompanies: Handler = async (ctx) => {
  const { crm, method, path, body } = ctx;

  // --- tags ---
  if (path === "/api/tags" && method === "GET") {
    const items = crm.tags.map((t) => ({ ...t, usage_count: crm.entityTags.filter((e) => e.tag_id === t.id).length }));
    return ctx.reply(200, paginate(ctx, sortItems(items, ctx.q("sort")), 200));
  }
  if (path === "/api/tags" && method === "POST") {
    if (crm.tags.some((t) => t.name === body.name)) return ctx.fail(409, "tag_exists", "يوجد وسم بهذا الاسم");
    const tag = {
      id: nextId(crm, "t"),
      name: body.name,
      color: body.color ?? null,
      usage_count: 0,
      created_at: nowIso(),
    };
    crm.tags.push(tag);
    return ctx.reply(201, tag);
  }
  if ((path === "/api/tags/assign" || path === "/api/tags/unassign") && method === "POST") {
    const ids = (body.entity_ids as string[]) ?? [];
    const tagIds = (body.tag_ids as string[]) ?? [];
    let changed = 0;
    for (const id of ids)
      for (const tid of tagIds) {
        const idx = crm.entityTags.findIndex(
          (e) => e.entity_type === body.entity_type && e.entity_id === id && e.tag_id === tid,
        );
        if (path.endsWith("/assign") && idx < 0) {
          crm.entityTags.push({ entity_type: String(body.entity_type), entity_id: id, tag_id: tid });
          changed++;
        } else if (path.endsWith("/unassign") && idx >= 0) {
          crm.entityTags.splice(idx, 1);
          changed++;
        }
      }
    return ctx.reply(200, { changed });
  }
  const tagMatch = /^\/api\/tags\/([^/]+)$/.exec(path);
  if (tagMatch) {
    const tag = crm.tags.find((t) => t.id === tagMatch[1]);
    if (!tag) return ctx.fail(404, "not_found", "الوسم غير موجود");
    if (method === "PATCH") {
      Object.assign(tag, body);
      return ctx.reply(200, tag);
    }
    if (method === "DELETE") {
      crm.tags = crm.tags.filter((t) => t !== tag);
      crm.entityTags = crm.entityTags.filter((e) => e.tag_id !== tag.id);
      return ctx.reply(204);
    }
  }

  // --- saved views ---
  if (path === "/api/views" && method === "GET") {
    const entity = ctx.q("entity_type");
    return ctx.reply(
      200,
      paginate(
        ctx,
        crm.views.filter((v) => !entity || v.entity_type === entity),
        200,
      ),
    );
  }
  if (path === "/api/views" && method === "POST") {
    const view = {
      id: nextId(crm, "v"),
      entity_type: body.entity_type,
      name: body.name,
      filters_json: body.filters_json ?? {},
      columns_json: body.columns_json ?? [],
      sort_json: body.sort_json ?? null,
      owner_user_id: "1",
      is_shared: Boolean(body.is_shared),
      is_owner: true,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    crm.views.push(view);
    return ctx.reply(201, view);
  }
  const viewMatch = /^\/api\/views\/([^/]+)$/.exec(path);
  if (viewMatch) {
    const view = crm.views.find((v) => v.id === viewMatch[1]);
    if (!view) return ctx.fail(404, "not_found", "العرض غير موجود");
    if (method === "PATCH") {
      Object.assign(view, body, { updated_at: nowIso() });
      return ctx.reply(200, view);
    }
    if (method === "DELETE") {
      crm.views = crm.views.filter((v) => v !== view);
      return ctx.reply(204);
    }
    return ctx.reply(200, view);
  }

  // --- custom fields ---
  if (path === "/api/custom-fields" && method === "GET") {
    const entity = ctx.q("entity_type");
    return ctx.reply(
      200,
      paginate(
        ctx,
        crm.customFields.filter((f) => !entity || f.entity_type === entity),
        200,
      ),
    );
  }
  if (path === "/api/custom-fields" && method === "POST") {
    if (crm.customFields.some((f) => f.entity_type === body.entity_type && f.key === body.key))
      return ctx.fail(409, "field_exists", "يوجد حقل بهذا المفتاح");
    const field = { id: nextId(crm, "f"), options: null, is_required: false, order: 0, ...body, created_at: nowIso() };
    crm.customFields.push(field);
    return ctx.reply(201, field);
  }
  const fieldMatch = /^\/api\/custom-fields\/([^/]+)$/.exec(path);
  if (fieldMatch) {
    const field = crm.customFields.find((f) => f.id === fieldMatch[1]);
    if (!field) return ctx.fail(404, "not_found", "الحقل غير موجود");
    if (method === "PATCH") {
      Object.assign(field, body);
      return ctx.reply(200, field);
    }
    if (method === "DELETE") {
      crm.customFields = crm.customFields.filter((f) => f !== field);
      return ctx.reply(204);
    }
  }

  // --- duplicates, merge, bulk ---
  if (path === "/api/companies/duplicates" && method === "GET") {
    const a = crm.companies.find((c) => c.id === "c2");
    const b = crm.companies.find((c) => c.id === "c99");
    const groups =
      a && b
        ? [
            {
              reasons: ["name"],
              keys: ["روافد العمران"],
              companies: [a, b].map((c) => ({
                id: c.id,
                name: c.name,
                city: c.city,
                audit_class: c.audit_class,
                lifecycle_stage: c.lifecycle_stage,
                website: c.website,
                created_at: c.created_at,
              })),
            },
          ]
        : [];
    return ctx.reply(200, { groups, total: groups.length });
  }
  if (path === "/api/companies/merge" && method === "POST") {
    const primary = crm.companies.find((c) => c.id === body.primary_id);
    if (!primary) return ctx.fail(404, "not_found", "الشركة غير موجودة");
    const dupIds = (body.duplicate_ids as string[]) ?? [];
    for (const [field, cid] of Object.entries((body.field_choices as Record<string, string>) ?? {})) {
      const src = crm.companies.find((c) => c.id === cid);
      if (src && field !== "research_json") primary[field] = src[field];
    }
    crm.companies = crm.companies.filter((c) => !dupIds.includes(String(c.id)));
    return ctx.reply(200, { primary_id: primary.id, merged_ids: dupIds, moved: { contacts: 0 } });
  }
  if (path === "/api/companies/bulk" && method === "POST") {
    const ids = (body.ids as string[]) ?? [];
    let changed = 0;
    for (const id of ids) {
      const c = crm.companies.find((x) => x.id === id);
      if (!c) continue;
      changed++;
      if (body.action === "tag" && !crm.entityTags.some((e) => e.entity_id === id && e.tag_id === body.value))
        crm.entityTags.push({ entity_type: "company", entity_id: id, tag_id: String(body.value) });
      if (body.action === "untag")
        crm.entityTags = crm.entityTags.filter((e) => !(e.entity_id === id && e.tag_id === body.value));
      if (body.action === "assign_owner") c.owner_user_id = body.value ?? null;
      if (body.action === "set_lifecycle") c.lifecycle_stage = body.value;
      if (body.action === "archive") c.is_archived = true;
      if (body.action === "unarchive") c.is_archived = false;
    }
    return ctx.reply(200, { action: body.action, requested: ids.length, changed });
  }

  // --- exports (the grid builds links; the test only checks the URL) ---
  if (/^\/api\/exports\//.test(path)) return ctx.reply(200, "id,name\n", "text/csv");

  // --- companies ---
  if (path === "/api/companies/facets" && method === "GET") return ctx.reply(200, companyFacets(crm));
  if (path === "/api/companies/brief" && method === "POST") return ctx.reply(200, companyBriefs(crm, body));
  if (path === "/api/companies" && method === "GET") {
    return ctx.reply(
      200,
      paginate(
        ctx,
        filterCompanies(ctx).map((c) => companyOut(crm, c)),
      ),
    );
  }
  if (path === "/api/companies" && method === "POST") {
    if (!body.name) return ctx.fail(422, "validation_error", "اسم الشركة مطلوب");
    const c: Rec = {
      id: nextId(crm, "c"),
      name_normalized: body.name,
      legal_name: null,
      region: null,
      lifecycle_stage: "lead",
      targeting_decision: null,
      owner_user_id: null,
      source: "manual",
      is_archived: false,
      research_json: {},
      notes_summary: null,
      created_at: nowIso(),
      updated_at: nowIso(),
      created_by: "1",
      updated_by: "1",
      type: null,
      city: null,
      website: null,
      linkedin: null,
      general_phone: null,
      general_email: null,
      audit_class: null,
      fit_score: null,
      ...body,
    };
    delete c.tag_ids;
    crm.companies.unshift(c);
    audit(crm, "company.create", "company", String(c.id), null, { name: c.name });
    return ctx.reply(201, companyOut(crm, c));
  }
  const cvMatch = /^\/api\/companies\/([^/]+)\/custom-values$/.exec(path);
  if (cvMatch) {
    const id = cvMatch[1] ?? "";
    if (method === "PUT") crm.customValues[id] = { ...(crm.customValues[id] ?? {}), ...body };
    return ctx.reply(200, crm.customValues[id] ?? {});
  }
  const memMatch = /^\/api\/companies\/([^/]+)\/memory$/.exec(path);
  if (memMatch) {
    if (!crm.memory) return ctx.fail(404, "not_found", "غير موجود");
    const id = memMatch[1] ?? "";
    const list = (crm.memory[id] ??= []);
    if (method === "POST") {
      const doc = {
        id: nextId(crm, "m"),
        key: `company-${id}`,
        kind: "company_note",
        company_id: id,
        title: body.title,
        body_md: body.body_md,
        version: 1,
        is_active: true,
        source_url: null,
        verified_on: null,
        priority: 2,
        tags: [],
        origin: "user",
        created_at: nowIso(),
        updated_at: nowIso(),
        created_by: "1",
        updated_by: "1",
      };
      list.unshift(doc);
      return ctx.reply(201, doc);
    }
    return ctx.reply(200, { items: list, total: list.length });
  }
  // «طلب من الموقع» (api/app/integrations/routers/intake_review.py): merge adds the submitted channels to a contact of
  // the company or a new contact; dismiss forgets the request. Both clear the entry from research_json._intake_pending.
  const intakeMatch = /^\/api\/companies\/([^/]+)\/intake\/(merge|dismiss)$/.exec(path);
  if (intakeMatch && method === "POST") {
    const c = crm.companies.find((x) => x.id === intakeMatch[1]);
    if (!c) return ctx.fail(404, "not_found", "الشركة غير موجودة");
    const research = { ...((c.research_json as Rec | null) ?? {}) };
    const pending = (Array.isArray(research._intake_pending) ? research._intake_pending : []) as Rec[];
    if (!pending.length) return ctx.fail(404, "no_intake_pending", "لا يوجد طلب من الموقع بانتظار المراجعة");
    const entryId = typeof body.entry_id === "string" ? body.entry_id : null;
    const entry = entryId ? pending.find((p) => p.id === entryId) : pending[pending.length - 1];
    if (!entry) return ctx.fail(404, "not_found", "طلب الموقع غير موجود");
    const remaining = intakeMatch[2] === "dismiss" && !entryId ? [] : pending.filter((p) => p !== entry);
    const out: Rec = { company_id: c.id, entry_id: entry.id, contact_id: null, created_contact: false, added_channels: [], skipped_channels: [], pending: remaining.length };
    if (intakeMatch[2] === "merge") {
      let target = typeof body.contact_id === "string" ? crm.contacts.find((p) => p.id === body.contact_id) : undefined;
      if (body.contact_id && (!target || target.company_id !== c.id)) return ctx.fail(422, "invalid_contact", "جهة الاتصال ليست من هذه الشركة");
      const values = [entry.phone, entry.email].filter((v): v is string => typeof v === "string" && v.length > 0);
      if (!target) {
        target = {
          id: nextId(crm, "p"),
          company_id: c.id,
          full_name: str(body.full_name) || str(entry.contact_name) || "جهة اتصال من الموقع",
          role: null,
          is_decision_maker: false,
          consent_status: "unknown",
          source: "website",
          channels: [],
          created_at: nowIso(),
          updated_at: nowIso(),
        };
        crm.contacts.push(target);
        out.created_contact = true;
      }
      const owner = target;
      const channels = values.map((v, i) => ({
        id: nextId(crm, "ch"),
        contact_id: owner.id,
        kind: v.includes("@") ? "email" : "mobile",
        value_raw: v,
        value_e164: v.includes("@") ? null : v,
        value_normalized: v,
        is_primary: i === 0,
        wa_exists: null,
        source: "website",
        created_at: nowIso(),
      }));
      owner.channels = [...((owner.channels as Rec[] | undefined) ?? []), ...channels];
      out.contact_id = owner.id;
      out.added_channels = values;
    }
    if (remaining.length) research._intake_pending = remaining;
    else delete research._intake_pending;
    c.research_json = research;
    audit(crm, `intake.${intakeMatch[2]}`, "company", String(c.id), null, out);
    return ctx.reply(200, out);
  }
  const archMatch = /^\/api\/companies\/([^/]+)\/(archive|unarchive)$/.exec(path);
  if (archMatch && method === "POST") {
    const c = crm.companies.find((x) => x.id === archMatch[1]);
    if (!c) return ctx.fail(404, "not_found", "الشركة غير موجودة");
    c.is_archived = archMatch[2] === "archive";
    return ctx.reply(200, companyOut(crm, c));
  }
  const coMatch = /^\/api\/companies\/([^/]+)$/.exec(path);
  if (coMatch) {
    const c = crm.companies.find((x) => x.id === coMatch[1]);
    if (!c) return ctx.fail(404, "not_found", "الشركة غير موجودة");
    if (method === "GET") {
      const contacts = crm.contacts.filter((p) => p.company_id === c.id);
      return ctx.reply(200, {
        ...companyOut(crm, c),
        contacts,
        custom_values: crm.customValues[String(c.id)] ?? {},
        counts: {
          open_tasks: crm.tasks.filter((t) => t.company_id === c.id && t.status === "open").length,
          conversations: 0,
          deals: crm.deals.filter((d) => d.company_id === c.id).length,
        },
      });
    }
    if (method === "PATCH") {
      const before: Rec = {};
      for (const k of Object.keys(body)) before[k] = c[k];
      Object.assign(c, body, { updated_at: nowIso() });
      if (typeof body.name === "string") c.name_normalized = body.name;
      audit(crm, "company.update", "company", String(c.id), before, body);
      return ctx.reply(200, companyOut(crm, c));
    }
    if (method === "DELETE") {
      crm.companies = crm.companies.filter((x) => x !== c);
      return ctx.reply(204);
    }
  }

  // --- conversations (404 unless a test provides them) ---
  if (path === "/api/conversations" && method === "GET") {
    if (!crm.conversations) return ctx.fail(404, "not_found", "غير موجود");
    const companyId = ctx.q("company_id");
    return ctx.reply(
      200,
      paginate(
        ctx,
        crm.conversations.filter((c) => !companyId || c.company_id === companyId),
      ),
    );
  }
  return false;
};
