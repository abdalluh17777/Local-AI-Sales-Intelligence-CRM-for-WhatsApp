// Deals (list, board, forecast, move, won/lost) and quotes (HTML, PDF). Pipelines/products: pipelines.ts.

import { nextId, nowIso, paginate, sortItems, str, type Handler } from "./core";
import type { CrmState, Rec } from "./state";

function stagesOf(p: Rec): Rec[] {
  return (p.stages as Rec[] | undefined) ?? [];
}

function stageById(crm: CrmState, id: unknown): Rec | undefined {
  for (const p of crm.pipelines) for (const s of stagesOf(p)) if (s.id === id) return s;
  return undefined;
}

function refreshDeal(crm: CrmState, d: Rec) {
  const st = stageById(crm, d.stage_id);
  d.stage_name = st?.name ?? null;
  d.status = d.won_at ? "won" : d.lost_at ? "lost" : "open";
  d.weighted_value_sar = d.value_sar !== null && d.probability !== null ? (Number(d.value_sar) * Number(d.probability)) / 100 : null;
  d.company_name = crm.companies.find((c) => c.id === d.company_id)?.name ?? d.company_name ?? null;
}

function priceFor(crm: CrmState, plan: unknown): number | null {
  if (plan === "trial") return 3 * Number(crm.products.find((p) => p.plan === "basic")?.monthly_sar ?? 0);
  const p = crm.products.find((x) => x.plan === plan);
  return (p?.annual_sar as number | null | undefined) ?? null;
}

function quoteTotals(items: Rec[], vatRate: number, inclusive: boolean) {
  const lines = items.map((i) => ({ ...i, qty: Number(i.qty ?? 1), line_total_sar: Number(i.qty ?? 1) * Number(i.unit_price_sar ?? 0) }));
  const subtotal = lines.reduce((s, l) => s + l.line_total_sar, 0);
  const net = inclusive ? subtotal / (1 + vatRate) : subtotal;
  const vat = net * vatRate;
  return { lines, totals: { subtotal_sar: subtotal, net_sar: net, vat_rate: vatRate, vat_sar: vat, total_sar: net + vat, prices_include_vat: inclusive, currency: "SAR" } };
}

export const handleDeals: Handler = async (ctx) => {
  const { crm, method, path, body } = ctx;

  // --- deals ---
  if (path === "/api/deals/board" && method === "GET") {
    const p = crm.pipelines.find((x) => x.id === ctx.q("pipeline_id")) ?? crm.pipelines.find((x) => x.is_default) ?? crm.pipelines[0];
    if (!p) return ctx.fail(404, "not_found", "لا يوجد خط مبيعات");
    const plans = ctx.qa("plan");
    const owner = ctx.q("owner_user_id");
    const q = ctx.q("q");
    const deals = crm.deals.filter(
      (d) =>
        d.pipeline_id === p.id &&
        (!plans.length || plans.includes(str(d.plan))) &&
        (!owner || d.owner_user_id === owner) &&
        (!q || str(d.title).includes(q) || str(d.company_name).includes(q)),
    );
    deals.forEach((d) => refreshDeal(crm, d));
    const stages = sortItems(stagesOf(p), "sort_order").map((s) => {
      const ds = deals.filter((d) => d.stage_id === s.id);
      return {
        stage: s,
        deals: ds,
        count: ds.length,
        total_value_sar: ds.reduce((a, d) => a + Number(d.value_sar ?? 0), 0),
        weighted_value_sar: ds.reduce((a, d) => a + Number(d.weighted_value_sar ?? 0), 0),
      };
    });
    const open = deals.filter((d) => d.status === "open");
    return ctx.reply(200, {
      pipeline: p,
      stages,
      totals: {
        count: deals.length,
        open_count: open.length,
        open_value_sar: open.reduce((a, d) => a + Number(d.value_sar ?? 0), 0),
        weighted_value_sar: open.reduce((a, d) => a + Number(d.weighted_value_sar ?? 0), 0),
      },
    });
  }
  if (path === "/api/deals/forecast" && method === "GET") {
    const open = crm.deals.filter((d) => !d.won_at && !d.lost_at);
    const sum = (ds: Rec[]) => ({
      count: ds.length,
      value_sar: ds.reduce((a, d) => a + Number(d.value_sar ?? 0), 0),
      weighted_sar: ds.reduce((a, d) => a + (Number(d.value_sar ?? 0) * Number(d.probability ?? 0)) / 100, 0),
    });
    return ctx.reply(200, {
      months: [
        { month: "2026-10", ...sum([]) },
        { month: "2026-11", ...sum(open) },
        { month: "2026-12", ...sum([]) },
      ],
      total: sum(open),
      overdue: sum([]),
      unscheduled: sum([]),
    });
  }
  if (path === "/api/deals" && method === "GET") {
    let items = crm.deals;
    items.forEach((d) => refreshDeal(crm, d));
    const companyId = ctx.q("company_id");
    if (companyId) items = items.filter((d) => d.company_id === companyId);
    const status = ctx.qa("status");
    if (status.length) items = items.filter((d) => status.includes(String(d.status)));
    const plans = ctx.qa("plan");
    if (plans.length) items = items.filter((d) => plans.includes(String(d.plan)));
    const owner = ctx.q("owner_user_id");
    if (owner) items = items.filter((d) => d.owner_user_id === owner);
    const pipeline = ctx.q("pipeline_id");
    if (pipeline) items = items.filter((d) => d.pipeline_id === pipeline);
    const q = ctx.q("q");
    if (q) items = items.filter((d) => String(d.title).includes(q) || str(d.company_name).includes(q));
    return ctx.reply(200, paginate(ctx, sortItems(items, ctx.q("sort") ?? "-updated_at")));
  }
  if (path === "/api/deals" && method === "POST") {
    const company = crm.companies.find((c) => c.id === body.company_id);
    if (!company) return ctx.fail(422, "validation_error", "الشركة مطلوبة");
    const pipeline = crm.pipelines.find((p) => p.id === body.pipeline_id) ?? crm.pipelines.find((p) => p.is_default) ?? crm.pipelines[0];
    const stage = stageById(crm, body.stage_id) ?? stagesOf(pipeline ?? {})[0];
    const d: Rec = {
      id: nextId(crm, "d"),
      company_id: company.id,
      company_name: company.name,
      primary_contact_id: body.primary_contact_id ?? null,
      primary_contact_name: null,
      pipeline_id: pipeline?.id ?? null,
      stage_id: stage?.id ?? null,
      title: body.title || `اشتراك معمار — ${String(company.name)}`,
      plan: body.plan ?? null,
      value_sar: body.value_sar ?? priceFor(crm, body.plan),
      probability: body.probability ?? stage?.probability ?? 0,
      expected_close_on: body.expected_close_on ?? null,
      lost_reason: null,
      won_at: null,
      lost_at: null,
      owner_user_id: body.owner_user_id ?? "1",
      owner_name: "عبدالله",
      created_at: nowIso(),
      updated_at: nowIso(),
      created_by: "1",
      updated_by: "1",
    };
    refreshDeal(crm, d);
    crm.deals.push(d);
    return ctx.reply(201, d);
  }
  const action = /^\/api\/deals\/([^/]+)\/(move|won|lost)$/.exec(path);
  if (action && method === "POST") {
    const d = crm.deals.find((x) => x.id === action[1]);
    if (!d) return ctx.fail(404, "not_found", "الصفقة غير موجودة");
    if (action[2] === "move") {
      const st = stageById(crm, body.stage_id);
      if (!st) return ctx.fail(422, "invalid_stage", "المرحلة غير موجودة");
      if (st.is_lost && !body.lost_reason) return ctx.fail(422, "lost_reason_required", "سبب الخسارة مطلوب");
      d.stage_id = st.id;
      d.probability = st.probability;
      d.won_at = st.is_won ? nowIso() : null;
      d.lost_at = st.is_lost ? nowIso() : null;
      d.lost_reason = st.is_lost ? body.lost_reason : null;
    }
    if (action[2] === "won") {
      d.won_at = nowIso();
      d.lost_at = null;
      const st = stagesOf(crm.pipelines.find((p) => p.id === d.pipeline_id) ?? {}).find((s) => s.is_won);
      if (st) d.stage_id = st.id;
    }
    if (action[2] === "lost") {
      if (!body.lost_reason) return ctx.fail(422, "lost_reason_required", "سبب الخسارة مطلوب");
      d.lost_at = nowIso();
      d.won_at = null;
      d.lost_reason = body.lost_reason;
      const st = stagesOf(crm.pipelines.find((p) => p.id === d.pipeline_id) ?? {}).find((s) => s.is_lost);
      if (st) d.stage_id = st.id;
    }
    refreshDeal(crm, d);
    return ctx.reply(200, d);
  }
  const dMatch = /^\/api\/deals\/([^/]+)$/.exec(path);
  if (dMatch) {
    const d = crm.deals.find((x) => x.id === dMatch[1]);
    if (!d) return ctx.fail(404, "not_found", "الصفقة غير موجودة");
    if (method === "PATCH") {
      Object.assign(d, body, { updated_at: nowIso() });
      if ("plan" in body && !("value_sar" in body)) d.value_sar = priceFor(crm, body.plan);
    }
    if (method === "DELETE") {
      crm.deals = crm.deals.filter((x) => x !== d);
      return ctx.reply(204);
    }
    refreshDeal(crm, d);
    return ctx.reply(200, d);
  }
  const dcv = /^\/api\/deals\/([^/]+)\/custom-values$/.exec(path);
  if (dcv) return ctx.reply(200, {});

  // --- quotes ---
  if (path === "/api/quotes" && method === "GET") {
    const dealId = ctx.q("deal_id");
    return ctx.reply(200, crm.quotes.filter((q) => !dealId || q.deal_id === dealId));
  }
  if (path === "/api/quotes" && method === "POST") {
    const { lines, totals } = quoteTotals((body.items as Rec[]) ?? [], Number(body.vat_rate ?? 0.15), Boolean(body.prices_include_vat));
    const n = crm.quotes.length + 1;
    const issued = nowIso().slice(0, 10);
    const validDays = Number(body.valid_days ?? 30);
    const validUntil = new Date(Date.parse(issued) + validDays * 86_400_000).toISOString().slice(0, 10);
    const q = {
      id: nextId(crm, "q"),
      deal_id: body.deal_id,
      number: `Q-2026-${String(n).padStart(4, "0")}`,
      status: "draft",
      is_expired: false,
      items: lines,
      totals,
      notes: body.notes ?? null,
      valid_days: validDays,
      issued_on: issued,
      valid_until: validUntil,
      pdf_path: null,
      pdf_attachment_id: null,
      created_at: nowIso(),
      updated_at: nowIso(),
      created_by: "1",
    };
    crm.quotes.push(q);
    return ctx.reply(201, q);
  }
  const qHtml = /^\/api\/quotes\/([^/]+)\/html$/.exec(path);
  if (qHtml) {
    const q = crm.quotes.find((x) => x.id === qHtml[1]);
    if (!q) return ctx.fail(404, "not_found", "العرض غير موجود");
    return ctx.reply(
      200,
      `<!doctype html><html lang="ar" dir="rtl"><body><h1>عرض سعر ${String(q.number)}</h1><p>الإجمالي: ${String((q.totals as Rec).total_sar)} ر.س</p></body></html>`,
      "text/html; charset=utf-8",
    );
  }
  const qPdf = /^\/api\/quotes\/([^/]+)\/pdf$/.exec(path);
  if (qPdf && method === "POST") {
    const q = crm.quotes.find((x) => x.id === qPdf[1]);
    if (!q) return ctx.fail(404, "not_found", "العرض غير موجود");
    const att = {
      id: nextId(crm, "at"),
      entity_type: "deal",
      entity_id: q.deal_id,
      file_name: `${String(q.number)}.pdf`,
      mime: "application/pdf",
      size: 48_000,
      sha256: null,
      stored_path: "deal/x.pdf",
      download_url: "",
      created_at: nowIso(),
      created_by: "1",
    };
    crm.attachments.push(att);
    q.pdf_attachment_id = att.id;
    return ctx.reply(201, att);
  }
  const qStatus = /^\/api\/quotes\/([^/]+)\/status$/.exec(path);
  if (qStatus && method === "POST") {
    const q = crm.quotes.find((x) => x.id === qStatus[1]);
    if (!q) return ctx.fail(404, "not_found", "العرض غير موجود");
    q.status = body.status;
    return ctx.reply(200, q);
  }
  const qMatch = /^\/api\/quotes\/([^/]+)$/.exec(path);
  if (qMatch) {
    const q = crm.quotes.find((x) => x.id === qMatch[1]);
    if (!q) return ctx.fail(404, "not_found", "العرض غير موجود");
    if (method === "PATCH") {
      const prev = q.totals as Rec;
      const vatRate = Number(body.vat_rate ?? prev.vat_rate ?? 0.15);
      const inclusive = Boolean(body.prices_include_vat ?? prev.prices_include_vat);
      const { lines, totals } = quoteTotals((body.items as Rec[] | undefined) ?? (q.items as Rec[]), vatRate, inclusive);
      Object.assign(q, { notes: body.notes ?? q.notes, valid_days: body.valid_days ?? q.valid_days, items: lines, totals, updated_at: nowIso() });
    }
    return ctx.reply(200, q);
  }
  return false;
};
