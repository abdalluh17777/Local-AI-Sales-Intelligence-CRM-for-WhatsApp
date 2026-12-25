// Activities (timeline, logging → follow-up task), attachments (multipart upload with the API's extension
// allow-list), notes.

import { multipartField, multipartFileName, nextId, nowIso, paginate, sortItems, type Handler } from "./core";
import type { Rec } from "./state";
import { createTask } from "./tasks";

const ALLOWED = ["pdf", "png", "jpg", "jpeg", "xlsx", "docx", "csv", "txt"];

export const handleTimeline: Handler = async (ctx) => {
  const { crm, method, path, body } = ctx;

  // --- activities ---
  if (path === "/api/activities" && method === "GET") {
    let items = crm.activities;
    for (const key of ["company_id", "contact_id", "deal_id"]) {
      const v = ctx.q(key);
      if (v) items = items.filter((a) => a[key] === v);
    }
    const kinds = ctx.qa("kind");
    if (kinds.length) items = items.filter((a) => kinds.includes(String(a.kind)));
    return ctx.reply(200, paginate(ctx, sortItems(items, "-occurred_at"), 20));
  }
  if (path === "/api/activities" && method === "POST") {
    const payload = (body.payload_json as Rec | null) ?? null;
    const a: Rec = {
      id: nextId(crm, "a"),
      kind: body.kind,
      company_id: body.company_id ?? null,
      company_name: crm.companies.find((c) => c.id === body.company_id)?.name ?? null,
      contact_id: body.contact_id ?? null,
      contact_name: null,
      deal_id: body.deal_id ?? null,
      ref_table: null,
      ref_id: null,
      summary: body.summary,
      payload_json: payload,
      occurred_at: body.occurred_at ?? nowIso(),
      actor_user_id: "1",
      actor_name: "عبدالله",
      created_at: nowIso(),
    };
    crm.activities.unshift(a);
    let followup: string | null = null;
    if (payload?.next_followup_at) {
      followup = String(
        createTask(crm, {
          title: `متابعة: ${String(body.summary).slice(0, 40)}`,
          kind: "followup",
          due_at: payload.next_followup_at,
          company_id: body.company_id,
        }).id,
      );
    }
    const company = crm.companies.find((c) => c.id === body.company_id);
    if (company && body.kind !== "note") {
      company.research_json = {
        ...(company.research_json as Rec | null),
        last_contact_at: a.occurred_at,
        last_contact_kind: body.kind,
      };
      if (company.lifecycle_stage === "lead") company.lifecycle_stage = "contacted";
    }
    return ctx.reply(201, { activity: a, followup_task_id: followup });
  }

  // --- attachments ---
  if (path === "/api/attachments" && method === "GET") {
    const type = ctx.q("entity_type");
    const id = ctx.q("entity_id");
    return ctx.reply(
      200,
      crm.attachments.filter((a) => a.entity_type === type && a.entity_id === id),
    );
  }
  if (path === "/api/attachments" && method === "POST") {
    const name = multipartFileName(ctx.raw) ?? "file";
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    if (!ALLOWED.includes(ext))
      return ctx.fail(422, "file_type_not_allowed", "نوع الملف غير مسموح", { extension: ext, allowed: ALLOWED });
    const att = {
      id: nextId(crm, "at"),
      entity_type: multipartField(ctx.raw, "entity_type") ?? "company",
      entity_id: multipartField(ctx.raw, "entity_id") ?? "",
      file_name: name,
      mime: null,
      size: ctx.raw.length,
      sha256: null,
      stored_path: `x/${name}`,
      download_url: "",
      created_at: nowIso(),
      created_by: "1",
    };
    crm.attachments.push(att);
    return ctx.reply(201, att);
  }
  const attDl = /^\/api\/attachments\/([^/]+)\/download$/.exec(path);
  if (attDl) return ctx.reply(200, "file", "application/octet-stream");
  const attMatch = /^\/api\/attachments\/([^/]+)$/.exec(path);
  if (attMatch) {
    const att = crm.attachments.find((a) => a.id === attMatch[1]);
    if (!att) return ctx.fail(404, "not_found", "الملف غير موجود");
    if (method === "DELETE") {
      crm.attachments = crm.attachments.filter((a) => a !== att);
      return ctx.reply(204);
    }
    return ctx.reply(200, att);
  }

  // --- notes ---
  if (path === "/api/notes" && method === "GET") return ctx.reply(200, { items: [], total: 0, page: 1, page_size: 50 });
  return false;
};
