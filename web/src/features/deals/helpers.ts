// Pure helpers of the deals screens: plan prices (value auto-fill), pipeline/stage ordering, the optimistic board
// move, quote totals (same rounding as the API's services/quotes.py `compute`), month labels.

import { dl } from "@/features/deals/i18n";
import type { Option } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { Board, BoardStage, Deal, DealPlan, Pipeline, Product, Quote, Stage } from "@/features/shared-crm/types";
import { LOCALE } from "@/lib/format";
import type { Tone } from "@/lib/status";

export const PLANS: DealPlan[] = ["basic", "professional", "enterprise", "trial"];
export const DEAL_STATUSES: Deal["status"][] = ["open", "won", "lost"];
export const QUOTE_STATUSES: Quote["status"][] = ["draft", "sent", "accepted", "rejected", "expired"];

export const planOptions: Option[] = PLANS.map((p) => ({ value: p, label: crm.plan[p] ?? p }));
export const statusOptions: Option[] = DEAL_STATUSES.map((s) => ({ value: s, label: crm.dealStatus[s] ?? s }));

export const DEAL_STATUS_TONE: Record<string, Tone> = { open: "info", won: "ok", lost: "bad" };
export const QUOTE_STATUS_TONE: Record<string, Tone> = {
  draft: "neutral",
  sent: "info",
  accepted: "ok",
  rejected: "bad",
  expired: "warn",
};

export function isPlan(value: string | null | undefined): value is DealPlan {
  return Boolean(value) && (PLANS as string[]).includes(value ?? "");
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** "12500", " 12,500 ", "١٢٥٠٠" → 12500; empty or invalid → null. */
export function parseAmount(text: string | null | undefined): number | null {
  const t = (text ?? "")
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[,،\s]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/**
 * Catalogue value of a plan (README "Deal value"): the annual price for basic/professional, 3 × the monthly
 * equivalent of basic for a trial, nothing for enterprise.
 */
export function planPrice(products: readonly Product[] | undefined, plan: string | null | undefined): number | null {
  if (!plan || !products) return null;
  if (plan === "enterprise") return null;
  if (plan === "trial") {
    const base = products.find((p) => p.plan === "basic");
    return base?.monthly_sar ? round2(3 * base.monthly_sar) : null;
  }
  return products.find((p) => p.plan === plan)?.annual_sar ?? null;
}

/**
 * Value field after a plan change: refilled from the catalogue when it is empty or still equals the previous plan's
 * price; a value the operator typed is kept. Enterprise has no price, so the field is left empty.
 */
export function valueAfterPlanChange(
  value: string,
  prevPlan: string | null | undefined,
  nextPlan: string | null | undefined,
  products: readonly Product[] | undefined,
): string {
  const current = parseAmount(value);
  const prevPrice = planPrice(products, prevPlan);
  const untouched = current === null || (prevPrice !== null && current === prevPrice);
  if (!untouched) return value;
  const next = planPrice(products, nextPlan);
  return next === null ? "" : String(next);
}

/** Default pipeline first, then by sort order. */
export function sortPipelines(list: readonly Pipeline[] | undefined): Pipeline[] {
  return [...(list ?? [])].sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.sort_order - b.sort_order);
}

export function stagesOf(pipeline: Pipeline | null | undefined): Stage[] {
  return [...(pipeline?.stages ?? [])].sort((a, b) => a.sort_order - b.sort_order);
}

export function firstOpenStage(pipeline: Pipeline | null | undefined): Stage | undefined {
  const stages = stagesOf(pipeline);
  return stages.find((s) => !s.is_won && !s.is_lost) ?? stages[0];
}

export function stageStatus(stage: Stage): Deal["status"] {
  return stage.is_won ? "won" : stage.is_lost ? "lost" : "open";
}

const weighted = (d: Deal) => ((d.value_sar ?? 0) * (d.probability ?? 0)) / 100;

export function columnTotals(deals: readonly Deal[]) {
  return {
    count: deals.length,
    total: round2(deals.reduce((s, d) => s + (d.value_sar ?? 0), 0)),
    weighted: round2(deals.reduce((s, d) => s + weighted(d), 0)),
  };
}

function withDeals(col: BoardStage, deals: Deal[]): BoardStage {
  const t = columnTotals(deals);
  return { ...col, deals, count: t.count, total_value_sar: t.total, weighted_value_sar: t.weighted };
}

/** The board after moving `dealId` to `stage` (what the API will do: status, probability 100/0/stage default). */
export function moveInBoard(board: Board, dealId: string, stage: Stage): Board {
  let moved: Deal | undefined;
  const without = board.stages.map((col) => {
    const found = col.deals.find((d) => d.id === dealId);
    if (!found) return col;
    moved = found;
    return withDeals(
      col,
      col.deals.filter((d) => d.id !== dealId),
    );
  });
  if (!moved) return board;
  const probability = stage.is_won ? 100 : stage.is_lost ? 0 : stage.probability;
  const updated: Deal = {
    ...moved,
    stage_id: stage.id,
    stage_name: stage.name,
    status: stageStatus(stage),
    probability,
    weighted_value_sar: moved.value_sar === null ? null : round2((moved.value_sar * probability) / 100),
  };
  return {
    ...board,
    stages: without.map((col) => (col.stage.id === stage.id ? withDeals(col, [updated, ...col.deals]) : col)),
  };
}

/** Line totals and VAT exactly as the API computes them (rounded to halalas). */
export function quoteTotals(items: readonly { qty: number; unit: number }[], vatRate: number, inclusive: boolean) {
  const subtotal = round2(items.reduce((s, i) => s + round2(i.qty * i.unit), 0));
  if (inclusive) {
    const net = vatRate ? round2(subtotal / (1 + vatRate)) : subtotal;
    return { subtotal, net, vat: round2(subtotal - net), total: subtotal };
  }
  const vat = round2(subtotal * vatRate);
  return { subtotal, net: subtotal, vat, total: round2(subtotal + vat) };
}

/** First quote line from the deal: the plan's wording and catalogue price (or the deal value). */
export function defaultQuoteLine(deal: Deal, products: readonly Product[] | undefined): { description: string; unit: number | null } {
  const plan = deal.plan ?? "none";
  const description = dl.editor.line[plan] ?? dl.editor.line.none ?? "";
  return { description, unit: planPrice(products, deal.plan) ?? deal.value_sar ?? null };
}

const monthFmt = new Intl.DateTimeFormat(LOCALE, { calendar: "gregory", month: "long", year: "numeric", timeZone: "UTC" });

/** "2026-10" → "أكتوبر 2026" (Western digits). */
export function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return monthFmt.format(new Date(Date.UTC(y, m - 1, 15)));
}

/** Number → input text ("" for null). */
export const numText = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

/** "2026-11-15" (or an ISO instant) → the value of an <input type="date">. */
export function toDateInput(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : "";
}
