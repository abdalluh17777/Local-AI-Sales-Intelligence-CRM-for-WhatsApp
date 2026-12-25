// Settings sections owned by backups (list, create, download, restore with "RESTORE"), import wizard
// (upload → analysis → preview → commit, history), audit log (filters, pagination).

import { multipartFileName, nowIso, paginate, type Ctx, type Handler } from "./core";
import type { CrmState, Rec } from "./state";

/**
 * The analysis as the API sends it. The API's `suggested_mapping` is target field → source header; the shared
 * state (state.ts) stores it the other way round (header → target), so it is inverted here when needed.
 */
function analysisOf(crm: CrmState): Rec {
  const a = crm.importAnalysis;
  const headers = new Set((a.headers as string[] | undefined) ?? []);
  const targets = new Set(((a.target_fields as Rec[] | undefined) ?? []).map((f) => String(f.key)));
  const m = (a.suggested_mapping as Record<string, string> | undefined) ?? {};
  const entries = Object.entries(m);
  const reversed = entries.length > 0 && entries.every(([k, v]) => headers.has(k) && targets.has(v));
  return { ...a, suggested_mapping: reversed ? Object.fromEntries(entries.map(([h, t]) => [t, h])) : m };
}

/** Same checks as resolve_mapping() in services/imports.py (null → suggested). */
async function resolveMapping(ctx: Ctx): Promise<Record<string, string> | null> {
  const a = analysisOf(ctx.crm);
  const given = ctx.body.mapping as Record<string, string> | null | undefined;
  const mapping = given ?? (a.suggested_mapping as Record<string, string>);
  const targets = new Set(((a.target_fields as Rec[] | undefined) ?? []).map((f) => String(f.key)));
  const unknown = Object.keys(mapping).filter((k) => !targets.has(k));
  if (unknown.length) {
    await ctx.fail(422, "invalid_mapping", "حقل هدف غير معروف في الربط", { fields: unknown });
    return null;
  }
  if (!mapping.name) {
    await ctx.fail(422, "missing_name_mapping", "لم يتم تحديد عمود اسم الشركة");
    return null;
  }
  const headers = Object.values(mapping);
  if (new Set(headers).size !== headers.length) {
    await ctx.fail(422, "invalid_mapping", "لا يمكن ربط العمود نفسه بأكثر من حقل");
    return null;
  }
  return mapping;
}

export const handleSettings: Handler = async (ctx) => {
  const { crm, method, path, body } = ctx;

  // --- backups ---
  if (path === "/api/backups" && method === "GET") return ctx.reply(200, crm.backups);
  if (path === "/api/backups" && method === "POST") {
    const b = { name: `salesai-manual-${crm.backups.length + 1}.zip`, size: 5_300_000, created_at: nowIso(), reason: body.reason ?? "manual", manifest: null };
    crm.backups.unshift(b);
    return ctx.reply(201, b);
  }
  const restore = /^\/api\/backups\/([^/]+)\/restore$/.exec(path);
  if (restore && method === "POST") {
    if (body.confirm !== "RESTORE") return ctx.fail(422, "confirm_required", "اكتب RESTORE للتأكيد");
    return ctx.reply(200, crm.restoreResult);
  }
  if (/^\/api\/backups\/([^/]+)\/download$/.test(path)) return ctx.reply(200, "zip", "application/zip");

  // --- imports ---
  if (path === "/api/imports/upload" && method === "POST") {
    const name = multipartFileName(ctx.raw) ?? "file.xlsx";
    if (!name.toLowerCase().endsWith(".xlsx")) return ctx.fail(422, "invalid_workbook", "تعذر فتح ملف Excel");
    return ctx.reply(201, { ...analysisOf(crm), file_name: name });
  }
  if (path === "/api/imports" && method === "GET") return ctx.reply(200, paginate(ctx, crm.imports, 50));
  const analysis = /^\/api\/imports\/([^/]+)\/analysis$/.exec(path);
  if (analysis) return ctx.reply(200, analysisOf(crm));
  const preview = /^\/api\/imports\/([^/]+)\/preview$/.exec(path);
  if (preview && method === "POST") {
    const mapping = await resolveMapping(ctx);
    if (!mapping) return true;
    return ctx.reply(200, {
      import_id: preview[1],
      sheet: body.sheet ?? "الشركات",
      header_row: body.header_row ?? 1,
      mapping,
      rows_detected: 3,
      valid: 2,
      rejected: 1,
      warnings: [{ row: 4, field: "name", code: "missing_name", message_ar: "الصف بلا اسم شركة" }],
      duplicates: [
        {
          row: 3,
          name: "شركة روافد العمران",
          matches: [{ company_id: "c2", name: "شركة روافد العمران", reason: "name_only", strength: "probable" }],
          default_decision: "skip",
        },
      ],
      sample_rows: crm.importAnalysis.sample_rows,
    });
  }
  const commit = /^\/api\/imports\/([^/]+)\/commit$/.exec(path);
  if (commit && method === "POST") {
    const mapping = await resolveMapping(ctx);
    if (!mapping) return true;
    const decisions = (body.decisions as Record<string, string> | undefined) ?? {};
    const updated = Object.values(decisions).filter((d) => d === "update").length;
    const created = 1 + Object.values(decisions).filter((d) => d === "create").length;
    const rec: Rec = {
      id: commit[1],
      file_name: crm.importAnalysis.file_name,
      sheet: body.sheet ?? "الشركات",
      mode: body.mode ?? "append",
      status: "completed",
      mapping_json: { mapping },
      rows_detected: 3,
      rows_imported: created,
      rows_updated: updated,
      rows_skipped: 3 - created - updated - 1,
      duplicates_json: [],
      backup_path: "data/backups/pre-import-2.zip",
      error: null,
      created_at: nowIso(),
      created_by: "1",
    };
    crm.imports.unshift(rec);
    return ctx.reply(200, {
      import_id: commit[1],
      status: "completed",
      sheet: rec.sheet,
      mode: rec.mode,
      rows_detected: 3,
      rows_imported: created,
      rows_updated: updated,
      rows_skipped: rec.rows_skipped,
      rows_rejected: 1,
      duplicates_detected: 1,
      contacts_created: created,
      channels_created: created,
      channels_skipped: 0,
      tagged: body.tag ? created : 0,
      first_campaign_tagged: 0,
      enriched_from_audit: body.merge_audit_sheets ? 1 : 0,
      backup_path: rec.backup_path,
      warnings: [],
    });
  }
  const imp = /^\/api\/imports\/([^/]+)$/.exec(path);
  if (imp && method === "GET") {
    const rec = crm.imports.find((i) => i.id === imp[1]);
    return rec ? ctx.reply(200, rec) : ctx.fail(404, "not_found", "غير موجود");
  }

  // --- audit (admin only) ---
  if (path === "/api/audit" && method === "GET") {
    if (ctx.api.state.user.role !== "admin") return ctx.fail(403, "forbidden", "لا تملك صلاحية تنفيذ هذا الإجراء");
    let items = crm.audit;
    for (const key of ["entity_type", "entity_id", "actor_user_id"]) {
      const v = ctx.q(key);
      if (v) items = items.filter((a) => a[key] === v);
    }
    const action = ctx.q("action");
    if (action) {
      const re = new RegExp(`^${action.replace(/[.]/g, "\\.").replace(/\*/g, ".*")}$`);
      items = items.filter((a) => re.test(String(a.action)));
    }
    const limit = Number(ctx.q("limit") ?? 100);
    const page = Number(ctx.q("page") ?? 1);
    return ctx.reply(200, { items: items.slice((page - 1) * limit, page * limit), total: items.length, page, page_size: limit });
  }

  return false;
};
