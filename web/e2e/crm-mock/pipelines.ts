// Pipelines and stages (settings › خطوط المبيعات), products. Mirrors api/app/services/pipelines.py: default stages
// on create, new stages before won/lost, won+lost rejected, 409 for stages/pipelines with deals and the last pipeline.

import { nextId, nowIso, type Handler } from "./core";
import type { Rec } from "./state";

const DEFAULT_STAGES: [string, number, boolean, boolean][] = [
  ["جديد", 5, false, false],
  ["تم التواصل", 10, false, false],
  ["رد مهتم", 25, false, false],
  ["تأهيل", 40, false, false],
  ["عرض/ديمو", 60, false, false],
  ["عرض سعر", 75, false, false],
  ["تفاوض", 85, false, false],
  ["مكسوبة", 100, true, false],
  ["مفقودة", 0, false, true],
];

function stagesOf(p: Rec): Rec[] {
  return (p.stages as Rec[] | undefined) ?? [];
}

function renumber(stages: Rec[]): Rec[] {
  return stages.map((s, i) => ({ ...s, sort_order: i }));
}

export const handlePipelines: Handler = async (ctx) => {
  const { crm, method, path, body } = ctx;

  // --- products and pipelines ---
  if (path === "/api/products" && method === "GET") return ctx.reply(200, crm.products);
  if (path === "/api/pipelines" && method === "GET") return ctx.reply(200, crm.pipelines);
  if (path === "/api/pipelines" && method === "POST") {
    const id = nextId(crm, "pl");
    const given = (body.stages as Rec[] | undefined) ?? [];
    const stages: Rec[] = given.length
      ? given
      : DEFAULT_STAGES.map(([name, probability, is_won, is_lost]) => ({ name, probability, is_won, is_lost }));
    const isDefault = Boolean(body.is_default) || !crm.pipelines.some((x) => x.is_default);
    if (isDefault) crm.pipelines.forEach((x) => (x.is_default = false));
    const p = {
      id,
      name: body.name,
      is_default: isDefault,
      sort_order: crm.pipelines.length,
      stages: stages.map((s, i) => ({ id: nextId(crm, "s"), pipeline_id: id, sort_order: i, probability: 0, is_won: false, is_lost: false, ...s })),
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    crm.pipelines.push(p);
    return ctx.reply(201, p);
  }
  const reorder = /^\/api\/pipelines\/([^/]+)\/stages\/reorder$/.exec(path);
  if (reorder && method === "POST") {
    const p = crm.pipelines.find((x) => x.id === reorder[1]);
    if (!p) return ctx.fail(404, "not_found", "خط المبيعات غير موجود");
    const ids = (body.stage_ids as string[]) ?? [];
    const current = stagesOf(p);
    if (ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every((id) => current.some((s) => s.id === id)))
      return ctx.fail(422, "invalid_order", "يجب إرسال كل مراحل الخط مرة واحدة");
    p.stages = ids.map((id, i) => ({ ...(current.find((s) => s.id === id) as Rec), sort_order: i }));
    return ctx.reply(200, p);
  }
  const stageMatch = /^\/api\/pipelines\/([^/]+)\/stages(?:\/([^/]+))?$/.exec(path);
  if (stageMatch) {
    const p = crm.pipelines.find((x) => x.id === stageMatch[1]);
    if (!p) return ctx.fail(404, "not_found", "خط المبيعات غير موجود");
    if (!stageMatch[2] && method === "POST") {
      if (body.is_won && body.is_lost) return ctx.fail(422, "invalid_stage", "لا يمكن أن تكون المرحلة مكسوبة ومفقودة معاً");
      const stages = [...stagesOf(p)];
      const closed = stages.findIndex((s) => s.is_won || s.is_lost);
      const position =
        typeof body.sort_order === "number"
          ? Math.max(0, Math.min(body.sort_order, stages.length))
          : closed >= 0 && !body.is_won && !body.is_lost
            ? closed
            : stages.length;
      stages.splice(position, 0, { id: nextId(crm, "s"), pipeline_id: p.id, probability: 0, is_won: false, is_lost: false, ...body });
      p.stages = renumber(stages);
      return ctx.reply(201, p);
    }
    const s = stagesOf(p).find((x) => x.id === stageMatch[2]);
    if (!s) return ctx.fail(404, "not_found", "المرحلة غير موجودة");
    if (method === "PATCH") {
      const next = { ...s, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null && v !== undefined)) };
      if (next.is_won && next.is_lost) return ctx.fail(422, "invalid_stage", "لا يمكن أن تكون المرحلة مكسوبة ومفقودة معاً");
      Object.assign(s, next);
    }
    if (method === "DELETE") {
      const deals = crm.deals.filter((d) => d.stage_id === s.id).length;
      if (deals) return ctx.fail(409, "has_deals", "لا يمكن حذف مرحلة تحتوي على صفقات", { deals });
      p.stages = renumber(stagesOf(p).filter((x) => x !== s));
    }
    return ctx.reply(200, p);
  }
  const plMatch = /^\/api\/pipelines\/([^/]+)$/.exec(path);
  if (plMatch) {
    const p = crm.pipelines.find((x) => x.id === plMatch[1]);
    if (!p) return ctx.fail(404, "not_found", "خط المبيعات غير موجود");
    if (method === "PATCH") {
      if (body.is_default) crm.pipelines.forEach((x) => (x.is_default = false));
      Object.assign(p, Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null && v !== undefined)), { updated_at: nowIso() });
    }
    if (method === "DELETE") {
      const deals = crm.deals.filter((d) => d.pipeline_id === p.id).length;
      if (deals) return ctx.fail(409, "has_deals", "لا يمكن حذف خط مبيعات يحتوي على صفقات", { deals });
      if (crm.pipelines.length === 1) return ctx.fail(409, "last_pipeline", "لا يمكن حذف آخر خط مبيعات");
      crm.pipelines = crm.pipelines.filter((x) => x !== p);
      if (p.is_default && crm.pipelines[0]) crm.pipelines[0].is_default = true;
      return ctx.reply(204);
    }
    return ctx.reply(200, p);
  }
  return false;
};
