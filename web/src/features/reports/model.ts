// Non-component helpers of the reports screen: the period (range → from/to), defensive readers that turn any
// answer into the shapes the cards draw (unknown fields ignored, missing arrays empty, missing numbers null), the
// heatmap ramp and the display formats.

import { isApiError } from "@/lib/api/client";
import { formatNumber, LOCALE, TIME_ZONE } from "@/lib/format";
import { tr } from "@/features/reports/i18n";

export const RANGES = ["7d", "30d", "90d"] as const;
export type Range = (typeof RANGES)[number];
const RANGE_DAYS: Record<Range, number> = { "7d": 7, "30d": 30, "90d": 90 };

export const TAB_KEYS = ["funnel", "heatmap", "campaigns", "templates", "activity", "pipeline", "responses"] as const;
export type TabKey = (typeof TAB_KEYS)[number];

export const FUNNEL_GROUPS = ["audit_class", "city", "campaign", "variant", "owner"] as const;
export const ACTIVITY_GROUPS = ["user", "shift", "day"] as const;
export const STEPS = ["targeted", "sent", "delivered", "read", "replied", "interested", "demo", "quote", "won"] as const;

export function asRange(v: string | null): Range {
  return RANGES.includes(v as Range) ? (v as Range) : "30d";
}

export function asTab(v: string | null): TabKey {
  return TAB_KEYS.includes(v as TabKey) ? (v as TabKey) : "funnel";
}

const ymd = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** `from`/`to` (Riyadh days, inclusive) of the last N days, for the endpoints that take dates instead of `range`. */
export function periodParams(range: Range, now: number = Date.now()): { from: string; to: string } {
  const days = RANGE_DAYS[range];
  return { from: ymd(new Date(now - (days - 1) * 86_400_000)), to: ymd(new Date(now)) };
}

/** 404/405/501 and server errors: the report is not built yet or could not be computed. */
export function isReportUnavailable(err: unknown): boolean {
  return isApiError(err) && (err.status === 404 || err.status === 405 || err.status === 501 || err.status >= 500);
}

export type PlaceholderState = "loading" | "unavailable" | "error" | "empty" | null;

/** What a report card shows instead of its chart. */
export function placeholderState(q: { isPending: boolean; isError: boolean; error: unknown; data?: unknown }, empty: boolean): PlaceholderState {
  if (q.isPending) return "loading";
  if (q.isError && q.data === undefined) return isReportUnavailable(q.error) ? "unavailable" : "error";
  if (empty) return "empty";
  return null;
}

// --- defensive readers ----------------------------------------------------------------------------------------

export type Obj = Record<string, unknown>;
export const rec = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const recs = (v: unknown): Obj[] => arr(v).filter((x): x is Obj => Boolean(x) && typeof x === "object" && !Array.isArray(x));
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const int = (v: unknown): number => num(v) ?? 0;
export const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

export interface PeriodView {
  from: string;
  to: string;
}

export function periodOf(raw: unknown): PeriodView | null {
  const p = rec(rec(raw).period);
  const from = str(p.from_date);
  const to = str(p.to_date);
  return from && to ? { from, to } : null;
}

// overview
export interface OverviewView {
  replyRate: number | null;
  contacted: number | null;
  replied: number | null;
  avgFirstReply: number | null;
  dealsWon: number | null;
  dealsWonValue: number | null;
  messagesSent: number | null;
  messagesReceived: number | null;
  optOuts: number | null;
  conversationsOpen: number | null;
  campaignsRunning: number | null;
  ai: { accepted: number; edited: number; rejected: number; pending: number; rate: number | null };
  intents: { intent: string; label: string; count: number }[];
}

export function readOverview(raw: unknown): OverviewView {
  const o = rec(raw);
  const won = rec(o.deals_won);
  const ai = rec(o.ai_suggestions);
  return {
    replyRate: num(o.reply_rate),
    contacted: num(o.contacted_companies),
    replied: num(o.replied_companies),
    avgFirstReply: num(o.avg_first_reply_minutes),
    dealsWon: num(won.count),
    dealsWonValue: num(won.value_sar),
    messagesSent: num(o.messages_sent),
    messagesReceived: num(o.messages_received),
    optOuts: num(o.opt_outs),
    conversationsOpen: num(o.conversations_open),
    campaignsRunning: num(o.campaigns_running),
    ai: { accepted: int(ai.accepted), edited: int(ai.edited), rejected: int(ai.rejected), pending: int(ai.pending), rate: num(ai.acceptance_rate) },
    intents: recs(o.top_intents).map((i) => ({ intent: str(i.intent), label: str(i.label_ar) || str(i.intent), count: int(i.count) })),
  };
}

// funnel
export interface FunnelRowView {
  key: string;
  label: string;
  counts: Record<string, number>;
  conversion: Record<string, number | null>;
  overall: number | null;
}

export interface FunnelView {
  steps: string[];
  unit: string;
  rows: FunnelRowView[];
  total: FunnelRowView | null;
}

function funnelRow(raw: unknown): FunnelRowView {
  const r = rec(raw);
  const counts: Record<string, number> = {};
  for (const k of [...STEPS, "lost"]) counts[k] = int(r[k]);
  const conv = rec(r.conversion_pct);
  const conversion: Record<string, number | null> = {};
  for (const k of Object.keys(conv)) conversion[k] = num(conv[k]);
  return { key: str(r.key), label: str(r.label) || tr.total, counts, conversion, overall: num(r.overall_pct) };
}

export function readFunnel(raw: unknown): FunnelView {
  const o = rec(raw);
  const steps = arr(o.steps).filter((s): s is string => typeof s === "string");
  return {
    steps: steps.length ? steps : [...STEPS],
    unit: str(o.unit),
    rows: recs(o.rows).map(funnelRow),
    total: o.total ? funnelRow(o.total) : null,
  };
}

// heatmap
export interface HeatCellView {
  weekday: number;
  hour: number;
  sent: number;
  replies: number;
  rate: number | null;
}

export interface HeatmapView {
  weekdays: string[];
  cells: HeatCellView[][];
  best: { weekday: number; weekdayLabel: string; hour: number; rate: number; n: number; replies: number }[];
  minN: number;
  totalSent: number;
  rateTotal: number | null;
  maxRate: number;
}

const DEFAULT_WEEKDAYS = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

export function readHeatmap(raw: unknown): HeatmapView {
  const o = rec(raw);
  const names = arr(o.weekdays_ar).filter((s): s is string => typeof s === "string");
  const weekdays = DEFAULT_WEEKDAYS.map((d, i) => names[i] ?? d);
  const sent = arr(o.sent);
  const replies = arr(o.replies);
  const rates = arr(o.reply_rate);
  const minN = num(o.min_n) ?? 5;
  let maxRate = 0;
  const cells = weekdays.map((_, d) =>
    Array.from({ length: 24 }, (_, h): HeatCellView => {
      const n = int(arr(sent[d])[h]);
      const r = int(arr(replies[d])[h]);
      const rate = num(arr(rates[d])[h]) ?? (n > 0 ? r / n : null);
      if (rate !== null && n >= minN) maxRate = Math.max(maxRate, rate);
      return { weekday: d, hour: h, sent: n, replies: r, rate: n > 0 ? rate : null };
    }),
  );
  if (maxRate === 0) for (const row of cells) for (const c of row) if (c.rate !== null) maxRate = Math.max(maxRate, c.rate);
  return {
    weekdays,
    cells,
    best: recs(o.best_hours).map((b) => {
      const weekday = int(b.weekday);
      return { weekday, weekdayLabel: str(b.weekday_ar) || (weekdays[weekday] ?? ""), hour: int(b.hour), rate: num(b.rate) ?? 0, n: int(b.n), replies: int(b.replies) };
    }),
    minN,
    totalSent: num(o.total_sent) ?? cells.flat().reduce((a, c) => a + c.sent, 0),
    rateTotal: num(o.reply_rate_total),
    maxRate,
  };
}

/** Ramp level 0 (nothing sent) … 7 (best rate), relative to the best rate in the period. */
export function heatLevel(cell: HeatCellView, maxRate: number): number {
  if (cell.sent === 0 || cell.rate === null) return 0;
  if (maxRate <= 0) return 1;
  return Math.min(7, 1 + Math.floor((cell.rate / maxRate) * 6.999));
}

export const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

// campaigns and templates
export interface VariantView {
  label: string;
  sent: number;
  replied: number;
  optedOut: number;
  replyRate: number | null;
  lastUsed: string | null;
}

const variantOf = (v: Obj): VariantView => ({
  label: str(v.label) || "—",
  sent: int(v.sent),
  replied: int(v.replied),
  optedOut: int(v.opted_out),
  replyRate: num(v.reply_rate),
  lastUsed: str(v.last_used_at) || null,
});

export interface CampaignView {
  id: string;
  name: string;
  status: string;
  recipients: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  replyRate: number | null;
  optOutRate: number | null;
  best: VariantView | null;
  avgFirstReply: number | null;
}

export function readCampaigns(raw: unknown): CampaignView[] {
  return recs(rec(raw).campaigns).map((c) => ({
    id: str(c.id),
    name: str(c.name) || str(c.id),
    status: str(c.status),
    recipients: int(c.recipients),
    sent: int(c.sent),
    delivered: int(c.delivered),
    read: int(c.read),
    replied: int(c.replied),
    replyRate: num(c.reply_rate),
    optOutRate: num(c.opt_out_rate),
    best: c.best_variant && typeof c.best_variant === "object" ? variantOf(rec(c.best_variant)) : null,
    avgFirstReply: num(c.avg_first_reply_minutes),
  }));
}

export interface TemplateView extends VariantView {
  id: string;
  name: string;
  purpose: string;
  active: boolean;
  variants: VariantView[];
}

export function readTemplates(raw: unknown): TemplateView[] {
  return recs(rec(raw).templates).map((t) => ({
    ...variantOf(t),
    id: str(t.template_id),
    name: str(t.name) || str(t.template_id),
    purpose: str(t.purpose),
    active: t.is_active !== false,
    variants: recs(t.variants).map(variantOf),
  }));
}

// activity
export interface ActivityRowView {
  key: string;
  label: string;
  messagesSent: number;
  repliesHandled: number;
  tasksCompleted: number;
  callsLogged: number;
  activitiesTotal: number;
  accepted: number;
  edited: number;
  rejected: number;
  shiftHours: number;
}

function activityRow(r: Obj): ActivityRowView {
  return {
    key: str(r.key),
    label: str(r.label) || str(r.user_name) || str(r.key) || "—",
    messagesSent: int(r.messages_sent),
    repliesHandled: int(r.replies_handled),
    tasksCompleted: int(r.tasks_completed),
    callsLogged: int(r.calls_logged),
    activitiesTotal: int(r.activities_total),
    accepted: int(r.suggestions_accepted),
    edited: int(r.suggestions_edited),
    rejected: int(r.suggestions_rejected),
    shiftHours: num(r.shift_hours) ?? 0,
  };
}

export function readActivity(raw: unknown): { rows: ActivityRowView[]; total: ActivityRowView | null } {
  const o = rec(raw);
  return { rows: recs(o.rows).map(activityRow), total: o.total ? activityRow(rec(o.total)) : null };
}

// pipeline
export interface PipelineView {
  stages: { id: string; name: string; probability: number | null; isWon: boolean; isLost: boolean; count: number; value: number; weighted: number }[];
  open: { count: number | null; value: number | null };
  openWeighted: number | null;
  won: { count: number | null; value: number | null };
  lost: { count: number | null; value: number | null };
  winRate: number | null;
  avgDaysToWin: number | null;
  byMonth: { month: string; wonCount: number; wonValue: number; lostCount: number; lostValue: number }[];
  lostReasons: { reason: string; count: number; value: number }[];
  forecast: { month: string; count: number; value: number; weighted: number }[];
  overdue: { count: number; value: number };
  unscheduled: { count: number; value: number };
}

const cv = (v: unknown) => {
  const o = rec(v);
  return { count: num(o.count), value: num(o.value_sar) };
};

export function readPipeline(raw: unknown): PipelineView {
  const o = rec(raw);
  const f = rec(o.forecast);
  const bucket = (v: unknown) => ({ count: int(rec(v).count), value: int(rec(v).value_sar) });
  return {
    stages: recs(o.stages)
      .slice()
      .sort((a, b) => int(a.sort_order) - int(b.sort_order))
      .map((s) => ({
        id: str(s.stage_id),
        name: str(s.name),
        probability: num(s.probability),
        isWon: s.is_won === true,
        isLost: s.is_lost === true,
        count: int(s.count),
        value: int(s.value_sar),
        weighted: int(s.weighted_sar),
      })),
    open: cv(o.open),
    openWeighted: num(o.open_weighted_sar),
    won: cv(o.won),
    lost: cv(o.lost),
    winRate: num(o.win_rate),
    avgDaysToWin: num(o.avg_days_to_win),
    byMonth: recs(o.by_month).map((m) => ({
      month: str(m.month),
      wonCount: int(m.won_count),
      wonValue: int(m.won_value_sar),
      lostCount: int(m.lost_count),
      lostValue: int(m.lost_value_sar),
    })),
    lostReasons: recs(o.lost_reasons).map((r) => ({ reason: str(r.reason) || "—", count: int(r.count), value: int(r.value_sar) })),
    forecast: recs(f.months).map((m) => ({ month: str(m.month), count: int(m.count), value: int(m.value_sar), weighted: int(m.weighted_sar) })),
    overdue: bucket(f.overdue),
    unscheduled: bucket(f.unscheduled),
  };
}

// response times
export interface DistributionView {
  count: number;
  unanswered: number;
  avg: number | null;
  median: number | null;
  buckets: { key: string; label: string; count: number }[];
}

function distribution(v: unknown): DistributionView {
  const o = rec(v);
  return {
    count: int(o.count),
    unanswered: int(o.unanswered),
    avg: num(o.avg_minutes),
    median: num(o.median_minutes),
    buckets: recs(o.buckets).map((b) => ({ key: str(b.key), label: str(b.label_ar) || str(b.key), count: int(b.count) })),
  };
}

export function readResponseTimes(raw: unknown): { first: DistributionView; operator: DistributionView } {
  const o = rec(raw);
  return { first: distribution(o.first_reply), operator: distribution(o.operator_reply) };
}

// --- formats --------------------------------------------------------------------------------------------------

const oneDecimal = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });

/** Minutes as "45 دقيقة", "3.5 ساعة" or "2.1 يوم" (Western digits). */
export function formatMinutes(m: number | null | undefined): string {
  if (m === null || m === undefined || Number.isNaN(m)) return "—";
  if (m < 60) return tr.minutesShort(formatNumber(Math.round(m)));
  if (m < 1440) return tr.hoursShort(oneDecimal.format(m / 60));
  return tr.daysShort(oneDecimal.format(m / 1440));
}

/** "1,250,000 ر.س". */
export function formatSar(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return `${formatNumber(Math.round(v))} ر.س`;
}

const monthFmt = new Intl.DateTimeFormat(LOCALE, { calendar: "gregory", timeZone: "UTC", year: "numeric", month: "short" });

/** "2026-09" → "سبتمبر 2026" (Western digits). */
export function formatMonth(month: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(month);
  if (!m) return month;
  return monthFmt.format(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 15)));
}

/** Truncates a category label for an axis tick. */
export function shortLabel(s: string, max = 22): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
