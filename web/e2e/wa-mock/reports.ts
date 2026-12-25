// Reports mock (owned by the reports screen): /api/reports/* with seeded data shaped like app/reports/schemas.py.
// `data[name] = null` → 404 (report not built yet); `status[name] = 500` → that status; `?format=csv` → a CSV body.
// The overview scales with `range`, the funnel and activity reports follow `group_by`.

import { isoAt, type Ctx, type Handler, type Rec } from "./core";

export interface ReportsState {
  /** Per report name ("overview", "funnel", "reply-heatmap", …): the response, or null for 404. */
  data: Record<string, Rec | null>;
  /** Per report name: answer with this error status instead (e.g. 500). */
  status: Record<string, number>;
}

const filters = { account_id: null, campaign_id: null, owner_user_id: null };

function period(days: number): Rec {
  const to = new Date();
  const from = new Date(Date.now() - (days - 1) * 86_400_000);
  return { from_date: from.toISOString().slice(0, 10), to_date: to.toISOString().slice(0, 10), days, timezone: "Asia/Riyadh" };
}

const STEPS = ["targeted", "sent", "delivered", "read", "replied", "interested", "demo", "quote", "won"];

function funnelRow(key: string | null, label: string, targeted: number): Rec {
  const counts = [targeted, Math.round(targeted * 0.9), Math.round(targeted * 0.85), Math.round(targeted * 0.6), Math.round(targeted * 0.25), Math.round(targeted * 0.12), Math.round(targeted * 0.06), Math.round(targeted * 0.04), Math.round(targeted * 0.02)];
  const row: Rec = { key, label, lost: Math.round(targeted * 0.03) };
  STEPS.forEach((s, i) => (row[s] = counts[i]));
  const conv: Rec = {};
  STEPS.slice(1).forEach((s, i) => (conv[s] = counts[i] ? Math.round((1000 * (counts[i + 1] ?? 0)) / (counts[i] ?? 1)) / 10 : null));
  row.conversion_pct = conv;
  row.overall_pct = counts[1] ? Math.round((1000 * (counts[8] ?? 0)) / (counts[1] ?? 1)) / 10 : null;
  return row;
}

const GROUPS: Record<string, [string, string][]> = {
  audit_class: [["A1", "A1"], ["A2", "A2"], ["B", "B"], ["C", "C"]],
  city: [["الرياض", "الرياض"], ["جدة", "جدة"], ["الدمام", "الدمام"]],
  campaign: [["c1", "حملة المطورين – سبتمبر"], ["c2", "متابعة الرياض"]],
  variant: [["v1", "A"], ["v2", "B"], ["v3", "C"]],
  owner: [["1", "عبدالله"], ["2", "سارة"]],
};

function funnel(groupBy: string): Rec {
  const groups = GROUPS[groupBy] ?? GROUPS.audit_class ?? [];
  const rows = groups.map(([k, l], i) => funnelRow(k, l, 120 - i * 25));
  const total = funnelRow(null, "الإجمالي", rows.reduce((a, r) => a + Number(r.targeted), 0));
  return {
    period: period(30),
    filters,
    group_by: groupBy,
    unit: groupBy === "campaign" || groupBy === "variant" ? "recipient" : "company",
    steps: STEPS,
    rows,
    total,
  };
}

const WEEKDAYS = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

function heatmap(): Rec {
  const sent: number[][] = [];
  const replies: number[][] = [];
  const rate: (number | null)[][] = [];
  for (let d = 0; d < 7; d++) {
    sent.push([]);
    replies.push([]);
    rate.push([]);
    for (let h = 0; h < 24; h++) {
      const work = d <= 4 && h >= 8 && h <= 18;
      const n = work ? 6 + ((d * 7 + h) % 9) : h >= 19 && h <= 22 ? 2 : 0;
      const r = Math.floor(n * (work ? (h >= 9 && h <= 11 ? 0.5 : 0.2) : 0.5));
      sent[d]?.push(n);
      replies[d]?.push(r);
      rate[d]?.push(n ? Math.round((r / n) * 10000) / 10000 : null);
    }
  }
  const cells: Rec[] = [];
  for (let d = 0; d < 7; d++)
    for (let h = 0; h < 24; h++) {
      const n = sent[d]?.[h] ?? 0;
      if (n >= 5) cells.push({ weekday: d, weekday_ar: WEEKDAYS[d], hour: h, rate: rate[d]?.[h] ?? 0, n, replies: replies[d]?.[h] ?? 0 });
    }
  cells.sort((a, b) => Number(b.rate) - Number(a.rate) || Number(b.n) - Number(a.n));
  const totalSent = sent.flat().reduce((a, b) => a + b, 0);
  const totalReplies = replies.flat().reduce((a, b) => a + b, 0);
  return {
    period: period(30),
    filters,
    weekdays_ar: WEEKDAYS,
    sent,
    replies,
    reply_rate: rate,
    best_hours: cells.slice(0, 5),
    min_n: 5,
    total_sent: totalSent,
    total_replies: totalReplies,
    reply_rate_total: totalSent ? Math.round((totalReplies / totalSent) * 10000) / 10000 : null,
  };
}

function variant(id: string, label: string, sent: number, replied: number): Rec {
  return { variant_id: id, label, sent, replied, opted_out: 1, reply_rate: sent ? Math.round((replied / sent) * 10000) / 10000 : null };
}

function campaigns(): Rec {
  const row = (id: string, name: string, status: string, sent: number, replied: number): Rec => ({
    id,
    name,
    status,
    template_id: "t1",
    template_name: "افتتاحية المطورين",
    created_at: isoAt(-60 * 24 * 20),
    launched_at: isoAt(-60 * 24 * 18),
    recipients: sent + 5,
    counts: { sent, replied, excluded: 2 },
    sent,
    delivered: sent - 3,
    read: Math.round(sent * 0.7),
    replied,
    opted_out: 2,
    failed: 1,
    reply_rate: sent ? Math.round((replied / sent) * 10000) / 10000 : null,
    opt_out_rate: sent ? Math.round((2 / sent) * 10000) / 10000 : null,
    best_variant: variant("v1", "A", Math.round(sent / 2), Math.round(replied * 0.6)),
    variants: [variant("v1", "A", Math.round(sent / 2), Math.round(replied * 0.6)), variant("v2", "B", Math.round(sent / 2), Math.round(replied * 0.4))],
    avg_first_reply_minutes: 95,
    unknown_extra: { ignored: true },
  });
  return {
    period: period(30),
    filters,
    campaigns: [row("c1", "حملة المطورين – سبتمبر", "completed", 120, 30), row("c2", "متابعة الرياض", "running", 60, 9), row("c3", "مكة والمدينة", "paused", 40, 4)],
  };
}

function templates(): Rec {
  const tv = (id: string, label: string, sent: number, replied: number): Rec => ({ ...variant(id, label, sent, replied), last_used_at: isoAt(-60 * 5) });
  return {
    period: period(30),
    filters,
    templates: [
      {
        template_id: "t1",
        name: "افتتاحية المطورين",
        purpose: "opening",
        is_active: true,
        sent: 160,
        replied: 34,
        reply_rate: 0.2125,
        opted_out: 3,
        last_used_at: isoAt(-60 * 5),
        variants: [tv("v1", "A", 80, 20), tv("v2", "B", 80, 14)],
      },
      { template_id: "t2", name: "متابعة بعد أسبوع", purpose: "followup", is_active: true, sent: 60, replied: 9, reply_rate: 0.15, opted_out: 1, last_used_at: isoAt(-60 * 30), variants: [] },
    ],
  };
}

function activityRow(key: string, label: string, sent: number): Rec {
  return {
    key,
    label,
    user_id: "1",
    user_name: "عبدالله",
    started_at: null,
    ended_at: null,
    messages_sent: sent,
    replies_handled: Math.round(sent * 0.6),
    tasks_completed: 4,
    calls_logged: 2,
    activities_total: sent + 10,
    suggestions_accepted: 5,
    suggestions_edited: 2,
    suggestions_rejected: 1,
    shift_hours: 6.5,
  };
}

function activity(groupBy: string): Rec {
  const rows =
    groupBy === "day"
      ? [0, 1, 2, 3].map((i) => activityRow(new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10), new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10), 20 + i * 3))
      : groupBy === "shift"
        ? [activityRow("s1", "عبدالله · صباحية", 30), activityRow("s2", "سارة · مسائية", 22)]
        : [activityRow("1", "عبدالله", 48), activityRow("2", "سارة", 31)];
  const total = activityRow("", "الإجمالي", rows.reduce((a, r) => a + Number(r.messages_sent), 0));
  return { period: period(30), filters, group_by: groupBy, rows, total };
}

function pipeline(): Rec {
  const months = [5, 4, 3, 2, 1, 0].map((back) => {
    const d = new Date();
    d.setUTCDate(15);
    d.setUTCMonth(d.getUTCMonth() - back);
    return d.toISOString().slice(0, 7);
  });
  return {
    period: period(30),
    filters,
    pipeline_id: "p1",
    pipeline_name: "المبيعات",
    stages: [
      { stage_id: "s1", name: "تأهيل", sort_order: 1, probability: 10, is_won: false, is_lost: false, count: 8, value_sar: 240000, weighted_sar: 24000 },
      { stage_id: "s2", name: "عرض توضيحي", sort_order: 2, probability: 40, is_won: false, is_lost: false, count: 5, value_sar: 180000, weighted_sar: 72000 },
      { stage_id: "s3", name: "عرض سعر", sort_order: 3, probability: 70, is_won: false, is_lost: false, count: 3, value_sar: 120000, weighted_sar: 84000 },
      { stage_id: "s4", name: "مكسوبة", sort_order: 4, probability: 100, is_won: true, is_lost: false, count: 2, value_sar: 90000, weighted_sar: 90000 },
      { stage_id: "s5", name: "خاسرة", sort_order: 5, probability: 0, is_won: false, is_lost: true, count: 1, value_sar: 30000, weighted_sar: 0 },
    ],
    open: { count: 16, value_sar: 540000 },
    open_weighted_sar: 180000,
    won: { count: 2, value_sar: 90000 },
    lost: { count: 1, value_sar: 30000 },
    win_rate: 0.6667,
    by_month: months.map((m, i) => ({ month: m, won_count: i % 3, won_value_sar: (i % 3) * 45000, lost_count: i % 2, lost_value_sar: (i % 2) * 30000 })),
    lost_reasons: [
      { reason: "السعر مرتفع", count: 1, value_sar: 30000 },
      { reason: "لديهم نظام حالي", count: 1, value_sar: 25000 },
    ],
    avg_days_to_win: 21.5,
    forecast: {
      months: months.slice(3).map((m, i) => ({ month: m, count: i + 1, value_sar: (i + 1) * 60000, weighted_sar: (i + 1) * 30000 })),
      total: { count: 6, value_sar: 360000, weighted_sar: 180000 },
      overdue: { count: 1, value_sar: 40000, weighted_sar: 16000 },
      unscheduled: { count: 2, value_sar: 80000, weighted_sar: 8000 },
    },
  };
}

function distribution(scale: number): Rec {
  const counts = [12, 9, 6, 3, 1].map((c) => c * scale);
  const labels: [string, string][] = [
    ["lt_1h", "أقل من ساعة"],
    ["1_4h", "من 1 إلى 4 ساعات"],
    ["4_24h", "من 4 إلى 24 ساعة"],
    ["1_3d", "من يوم إلى 3 أيام"],
    ["gt_3d", "أكثر من 3 أيام"],
  ];
  return {
    count: counts.reduce((a, b) => a + b, 0),
    unanswered: 4 * scale,
    avg_minutes: 185 * scale,
    median_minutes: 75,
    buckets: labels.map(([key, label_ar], i) => ({ key, label_ar, count: counts[i] })),
  };
}

function overview(range: string | null): Rec {
  const days = range === "7d" ? 7 : range === "90d" ? 90 : 30;
  const f = days / 30;
  const r = (n: number) => Math.round(n * f);
  return {
    period: period(days),
    filters,
    companies_total: 420,
    contacted_companies: r(150),
    replied_companies: r(36),
    reply_rate: 0.24,
    avg_first_reply_minutes: 142.6,
    conversations_open: 23,
    deals_open: 16,
    deals_open_value_sar: 540000,
    deals_won: { count: r(3), value_sar: r(135000) },
    campaigns_running: 2,
    messages_sent: r(612),
    messages_received: r(188),
    opt_outs: r(4),
    ai_suggestions: { accepted: r(40), edited: r(12), rejected: r(8), pending: 5, acceptance_rate: 0.8667 },
    top_intents: [
      { intent: "interested", label_ar: "مهتم", count: r(14) },
      { intent: "wants_price", label_ar: "يسأل عن السعر", count: r(9) },
      { intent: "not_now", label_ar: "ليس الآن", count: r(6) },
    ],
  };
}

export function createReportsState(): ReportsState {
  return {
    data: {
      overview: overview("30d"),
      funnel: funnel("audit_class"),
      "reply-heatmap": heatmap(),
      campaigns: campaigns(),
      templates: templates(),
      activity: activity("user"),
      pipeline: pipeline(),
      "response-times": { period: period(30), filters, first_reply: distribution(2), operator_reply: distribution(1) },
    },
    status: {},
  };
}

/** The answer for this request: the seeded report, regenerated for the parameters it depends on (the overview always
 * follows `range`; set `data.overview = null` for a 404). */
function answer(ctx: Ctx, name: string, seeded: Rec): Rec {
  if (name === "overview") return overview(ctx.q("range"));
  if (name === "funnel" && ctx.q("group_by") && ctx.q("group_by") !== seeded.group_by) return funnel(ctx.q("group_by") ?? "audit_class");
  if (name === "activity" && ctx.q("group_by") && ctx.q("group_by") !== seeded.group_by) return activity(ctx.q("group_by") ?? "user");
  return seeded;
}

export const handleReports: Handler = async (ctx) => {
  if (ctx.method !== "GET") return false;
  const m = ctx.match(/^\/api\/reports\/([a-z-]+)$/);
  if (!m) return false;
  const name = m[0] ?? "";
  const area = ctx.wa.reportsArea;
  if (!(name in area.data)) return false;
  const status = area.status[name];
  if (status) return ctx.fail(status, "server_error", "حدث خطأ في الخادم");
  const seeded = area.data[name];
  if (!seeded) return ctx.fail(404, "not_found", "غير موجود");
  if (ctx.q("format") === "csv") return ctx.reply(200, "﻿المقياس,القيمة\nmock,1\n", "text/csv");
  return ctx.reply(200, answer(ctx, name, seeded));
};
