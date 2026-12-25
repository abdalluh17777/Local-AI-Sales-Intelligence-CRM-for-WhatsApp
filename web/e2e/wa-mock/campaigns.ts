// Campaigns mock (owned by the campaigns screens): list/CRUD, wizard steps (audience, plan, render), review grid,
// launch and control, monitor, results, re-run. Shapes follow api/app/campaigns/service.py (campaign_dict,
// recipient_dict, plan_campaign, monitor, results) and the pre-flight reasons of preflight.py.
// The seeded c1/c2 have no recipient rows (their `counts` are stored); tests that need rows call the seed helpers
// below (`seedRunningRecipients`, `seedCompletedRecipients`, `seedReviewCampaign`).

import { hasLink, isoAt, nextId, nowIso, paginate, str, waUsable, waVerified, type Ctx, type Gate, type Handler, type Rec } from "./core";
import { renderBody } from "./templates";

export interface CampaignsState {
  campaigns: Rec[];
  recipients: Rec[];
  /** When set, POST /render answers only once the test releases it (lets a test see the progress state). */
  renderGate: Gate | null;
  /** Outcome of the next POST /send-next-now. */
  sendNextMode: "ok" | "unknown" | "fail";
  /** Minutes the fake planner needs per recipient and account (409 window_too_small below that). */
  minutesPerRecipient: number;
  killSwitch: boolean;
}

export function campaignRecord(id: string, name: string, status: string, extra: Rec = {}): Rec {
  return {
    id,
    name,
    status,
    audience_filter_json: null,
    template_id: "t1",
    template_name: "افتتاحية ريحان",
    personalization_mode: "variables",
    approval_mode: "review_all",
    window_start: isoAt(-60 * 24),
    window_end: isoAt(60 * 24),
    business_hours_json: null,
    wa_account_ids: ["wa1"],
    daily_cap: null,
    min_gap_seconds: 90,
    jitter_pct: 40,
    no_links_first: true,
    dedupe_days: 14,
    seed: 7,
    launched_at: status === "draft" || status === "review" ? null : isoAt(-60 * 20),
    launched_by: "1",
    stats_json: {},
    counts: { total: 0 },
    created_at: isoAt(-60 * 24 * 2),
    updated_at: isoAt(-60),
    created_by: "1",
    ...extra,
  };
}

export function createCampaignsState(): CampaignsState {
  return {
    campaigns: [
      campaignRecord("c1", "حملة الرياض A1 — أكتوبر", "running", { counts: { total: 12, scheduled: 5, sent: 4, delivered: 1, replied: 2 } }),
      campaignRecord("c2", "حملة جدة التجريبية", "completed", { counts: { total: 8, read: 5, replied: 2, failed: 1 } }),
    ],
    recipients: [],
    renderGate: null,
    sendNextMode: "ok",
    minutesPerRecipient: 2,
    killSwitch: false,
  };
}

// --- pre-flight reasons (preflight.py) ---------------------------------------------------------------------

const REASONS: Record<string, [string, string]> = {
  no_channel: ["red", "لا يوجد رقم صالح لواتساب"],
  no_mobile: ["red", "لا يوجد رقم صالح لواتساب"],
  not_mobile: ["red", "رقم 920 أو ثابت لم يُتحقق من وجوده على واتساب"],
  wa_not_exists: ["red", "الرقم غير مسجل في واتساب"],
  blocklisted: ["red", "الرقم في قائمة المنع"],
  opted_out: ["red", "جهة الاتصال ألغت الاشتراك"],
  duplicate_company: ["red", "الشركة مكررة في الحملة"],
  recent_contact: ["red", "تم التواصل خلال فترة منع التكرار"],
  missing_variables: ["red", "متغيرات غير معبأة"],
  render_error: ["red", "تعذر توليد النص"],
  empty_text: ["red", "النص فارغ"],
  link_not_allowed: ["red", "الرسالة الأولى تحتوي رابطاً"],
  unverified: ["yellow", "الرقم لم يُتحقق منه في واتساب"],
  proofread_changes: ["yellow", "التدقيق اقترح تعديلات"],
  ai_hook_missing: ["yellow", "لم تُكتب جملة التخصيص"],
  too_long: ["yellow", "الرسالة طويلة"],
};

export function reason(code: string): Rec {
  const [level, message_ar] = REASONS[code] ?? ["red", code];
  return { code, level, message_ar };
}

function colorOf(reasons: Rec[]): string {
  const levels = new Set(reasons.map((r) => r.level));
  return levels.has("red") ? "red" : levels.has("yellow") ? "yellow" : "green";
}

const SENT = ["sent", "delivered", "read", "replied", "opted_out"];
const EDITABLE = ["draft", "review"];
const HOUR = 3_600_000;

// --- helpers -------------------------------------------------------------------------------------------------

function recipientsOf(s: CampaignsState, campaignId: unknown): Rec[] {
  return s.recipients.filter((r) => r.campaign_id === campaignId);
}

function countsOf(s: CampaignsState, c: Rec): Rec {
  const rows = recipientsOf(s, c.id);
  if (!rows.length) return (c.counts as Rec) ?? { total: 0 };
  const counts: Record<string, number> = {};
  for (const r of rows) counts[str(r.status)] = (counts[str(r.status)] ?? 0) + 1;
  counts.total = rows.length;
  return counts;
}

function campaignOut(ctx: Ctx, c: Rec): Rec {
  const t = ctx.wa.templates.find((x) => x.id === c.template_id);
  return { ...c, template_name: t ? t.name : c.template_id ? (c.template_name ?? null) : null, counts: countsOf(ctx.wa.campaignsArea, c) };
}

function pf(r: Rec): Rec {
  return (r.preflight as Rec | undefined) ?? {};
}

function recipientOut(r: Rec): Rec {
  const p = pf(r);
  const { sent_at: _sentAt, conversation_id: _conv, ...out } = r;
  return {
    ...out,
    color: p.color ?? null,
    render: p.render ?? null,
    planned_account_id: p.planned_account_id ?? null,
  };
}

/** Riyadh hour/day keys as the API's timeline (local ISO with +03:00, "YYYY-MM-DD"). */
function localHour(t: number): string {
  return `${new Date(t + 3 * HOUR).toISOString().slice(0, 13)}:00:00+03:00`;
}
function localDay(t: number): string {
  return new Date(t + 3 * HOUR).toISOString().slice(0, 10);
}

function channelOf(ctx: Ctx, channelId: unknown): Rec | null {
  for (const p of ctx.wa.contacts) {
    const ch = (p.channels as Rec[]).find((x) => x.id === channelId);
    if (ch) return ch;
  }
  return null;
}

function isBlocked(ctx: Ctx, e164: unknown): boolean {
  return ctx.wa.blocklist.some((b) => b.value_e164 === e164);
}

function recentContact(ctx: Ctx, companyId: unknown, days: number): boolean {
  if (!days || !companyId) return false;
  const since = Date.now() - days * 24 * HOUR;
  return ctx.wa.conversations.some((c) => c.company_id === companyId && Date.parse(str(c.last_activity_at)) >= since);
}

/** audience.pick_channel: decision maker's verified mobile → any verified → any unverified → none. */
function pickChannel(ctx: Ctx, companyId: string): { contact: Rec | null; channel: Rec | null; why: string | null } {
  const contacts = ctx.wa.contacts
    .filter((p) => p.company_id === companyId)
    .sort((a, b) => Number(Boolean(b.is_decision_maker)) - Number(Boolean(a.is_decision_maker)));
  const tiers: [Rec, Rec][][] = [[], [], []];
  let blocked = 0;
  for (const contact of contacts) {
    for (const ch of contact.channels as Rec[]) {
      if (!waUsable(ch)) continue;
      if (contact.consent_status === "opted_out" || isBlocked(ctx, ch.value_e164)) {
        blocked += 1;
        continue;
      }
      const tier = ch.wa_exists === true && contact.is_decision_maker ? 0 : ch.wa_exists === true ? 1 : 2;
      tiers[tier]?.push([contact, ch]);
    }
  }
  for (const tier of tiers) {
    const first = tier[0];
    if (first) return { contact: first[0], channel: first[1], why: null };
  }
  return { contact: null, channel: null, why: blocked ? "opted_out" : "no_mobile" };
}

function companyIdsFor(ctx: Ctx, filter: Rec): string[] {
  const companies = ctx.wa.companies.filter((c) => !c.is_archived);
  if (Array.isArray(filter.company_ids)) {
    const known = new Set(ctx.wa.companies.map((c) => c.id));
    return [...new Set((filter.company_ids as unknown[]).map(String))].filter((id) => known.has(id));
  }
  const list = (k: string) => (Array.isArray(filter[k]) ? (filter[k] as unknown[]).map(String) : []);
  const classes = list("audit_class");
  const cities = list("city");
  const tags = list("tag");
  const stages = list("lifecycle_stage");
  return companies
    .filter((c) => !classes.length || classes.includes(str(c.audit_class)))
    .filter((c) => !cities.length || cities.includes(str(c.city)))
    .filter((c) => !stages.length || stages.includes(str(c.lifecycle_stage)))
    .filter((c) => !tags.length || ((c.tags as Rec[] | string[]) ?? []).some((t) => tags.includes(typeof t === "string" ? t : str((t).name))))
    .filter(
      (c) =>
        filter.has_verified_mobile !== true ||
        ctx.wa.contacts.some((p) => p.company_id === c.id && (p.channels as Rec[]).some((ch) => waVerified(ch))),
    )
    .map((c) => str(c.id));
}

function newRecipient(c: Rec, extra: Rec): Rec {
  return {
    id: nextId("r"),
    campaign_id: c.id,
    company_id: null,
    company_name: null,
    contact_id: null,
    contact_name: null,
    channel_id: null,
    phone: null,
    wa_exists: null,
    variant_id: null,
    variant_label: null,
    rendered_text: null,
    ai_hook: null,
    preflight: {},
    status: "pending",
    send_at: null,
    message_id: null,
    message_status: null,
    updated_at: nowIso(),
    ...extra,
  };
}

/** audience.build_recipients: one row per company, `pending` or `excluded` with a reason. */
function buildRecipients(ctx: Ctx, c: Rec, ids: string[]): Rec {
  const s = ctx.wa.campaignsArea;
  s.recipients = s.recipients.filter((r) => r.campaign_id !== c.id);
  const byReason: Record<string, number> = {};
  let included = 0;
  for (const companyId of ids) {
    const company = ctx.wa.companies.find((x) => x.id === companyId);
    const picked = pickChannel(ctx, companyId);
    let why = picked.why;
    if (!why && recentContact(ctx, companyId, Number(c.dedupe_days ?? 0))) why = "recent_contact";
    const base = {
      company_id: companyId,
      company_name: company?.name ?? null,
      contact_id: picked.contact?.id ?? null,
      contact_name: picked.contact?.full_name ?? null,
      channel_id: picked.channel?.id ?? null,
      phone: picked.channel?.value_e164 ?? null,
      wa_exists: picked.channel?.wa_exists ?? null,
    };
    if (why) {
      byReason[why] = (byReason[why] ?? 0) + 1;
      s.recipients.push(newRecipient(c, { ...base, status: "excluded", preflight: { color: "red", reasons: [reason(why)], excluded_reason: why } }));
    } else {
      included += 1;
      const reasons = picked.channel?.wa_exists ? [] : [reason("unverified")];
      s.recipients.push(newRecipient(c, { ...base, preflight: { color: colorOf(reasons), reasons, stage: "audience" } }));
    }
  }
  const excluded = Object.values(byReason).reduce((a, b) => a + b, 0);
  return { total: ids.length, included, excluded, by_reason: byReason };
}

/** Channel + text checks (preflight.recipient_reasons + text_reasons, without proofreading). */
function checkRecipient(ctx: Ctx, c: Rec, r: Rec, extra: Rec[] = []): Rec[] {
  const reasons: Rec[] = [];
  const ch = channelOf(ctx, r.channel_id);
  if (!ch && !r.phone) reasons.push(reason("no_channel"));
  const waExists = ch ? ch.wa_exists : r.wa_exists;
  if (waExists === false) reasons.push(reason("wa_not_exists"));
  else if (waExists === null || waExists === undefined) reasons.push(reason("unverified"));
  if (isBlocked(ctx, ch?.value_e164 ?? r.phone)) reasons.push(reason("blocklisted"));
  if (recentContact(ctx, r.company_id, Number(c.dedupe_days ?? 0))) reasons.push(reason("recent_contact"));
  reasons.push(...extra);
  const text = str(r.rendered_text).trim();
  if (!extra.some((x) => x.code === "missing_variables")) {
    if (!text) reasons.push(reason("empty_text"));
    else {
      if (c.no_links_first !== false && hasLink(text)) reasons.push(reason("link_not_allowed"));
      if (text.length > 700) reasons.push(reason("too_long"));
    }
  }
  return reasons;
}

function setPreflight(r: Rec, reasons: Rec[], keep: Rec = {}) {
  const old = pf(r);
  const kept: Rec = {};
  for (const k of ["planned_account_id", "excluded_reason", "render"]) if (k in old) kept[k] = old[k];
  r.preflight = { ...kept, ...keep, color: colorOf(reasons), reasons, checked_at: nowIso(), missing_variables: [] };
}

function accountsOf(ctx: Ctx, c: Rec): Rec[] {
  const ids = (c.wa_account_ids as string[] | undefined) ?? [];
  if (ids.length) return ids.map((id) => ctx.wa.accounts.find((a) => a.id === id)).filter((a): a is Rec => Boolean(a));
  const def = ctx.wa.accounts.find((a) => a.is_default);
  return def ? [def] : ctx.wa.accounts.slice(0, 1);
}

function bumpStats(c: Rec, patch: Rec) {
  c.stats_json = { ...((c.stats_json) ?? {}), ...patch };
  c.updated_at = nowIso();
}

const PATCH_KEYS = [
  "name",
  "template_id",
  "personalization_mode",
  "approval_mode",
  "window_start",
  "window_end",
  "business_hours_json",
  "wa_account_ids",
  "daily_cap",
  "min_gap_seconds",
  "jitter_pct",
  "no_links_first",
  "dedupe_days",
];

/** Applies a PATCH/plan body; returns an error reply when it is refused, else null. */
async function applyPatch(ctx: Ctx, c: Rec, body: Rec): Promise<true | null> {
  const keys = Object.keys(body).filter((k) => PATCH_KEYS.includes(k));
  if (keys.some((k) => k !== "name") && !EDITABLE.includes(str(c.status))) {
    return ctx.fail(409, "campaign_locked", "لا يمكن تعديل حملة بعد إطلاقها", { status: c.status });
  }
  if (body.template_id && !ctx.wa.templates.some((t) => t.id === body.template_id)) {
    return ctx.fail(422, "invalid_template", "القالب غير موجود", { template_id: body.template_id });
  }
  const ws = body.window_start ?? c.window_start;
  const we = body.window_end ?? c.window_end;
  if (ws && we && Date.parse(str(we)) <= Date.parse(str(ws))) return ctx.fail(422, "invalid_window", "نهاية النافذة يجب أن تكون بعد بدايتها");
  for (const k of keys) {
    if (k === "name" && !body.name) continue;
    if (k === "no_links_first" && body.no_links_first === null) continue;
    c[k] = body[k];
  }
  c.updated_at = nowIso();
  return null;
}

function funnel(rows: Rec[]): Rec {
  const f = { recipients: 0, sent: 0, delivered: 0, read: 0, replied: 0, opted_out: 0, failed: 0 };
  for (const r of rows) {
    if (r.status === "excluded") continue;
    f.recipients += 1;
    if (r.status === "failed") f.failed += 1;
    const ms = r.message_status;
    if (r.message_id && ms !== "failed") {
      f.sent += 1;
      if (ms === "delivered" || ms === "read" || ms === "played") f.delivered += 1;
      if (ms === "read" || ms === "played") f.read += 1;
    }
    if ((r.status === "replied" || r.status === "opted_out") && r.message_id) f.replied += 1;
    if (r.status === "opted_out") f.opted_out += 1;
  }
  return {
    ...f,
    reply_rate: f.sent ? Math.round((f.replied / f.sent) * 10000) / 10000 : null,
    read_rate: f.sent ? Math.round((f.read / f.sent) * 10000) / 10000 : null,
  };
}


// --- seed helpers for tests ------------------------------------------------------------------------------------

const FAKE_COMPANIES = [
  "شركة ريحان العقارية",
  "شركة دار الأركان",
  "مجموعة الماجدية",
  "شركة إعمار المدينة",
  "شركة سمو العقارية",
  "شركة أملاك الرياض",
  "شركة نسيل العقارية",
  "شركة الأولى للتطوير",
  "شركة غصون الدولية",
  "مجموعة بن لادن العقارية",
  "شركة رافال",
  "شركة مسكن العربية",
];

/** c1 (running): 12 recipients matching its stored counts (scheduled 5, sent 4, delivered 1, replied 2). */
export function seedRunningRecipients(s: CampaignsState, campaignId = "c1") {
  const c = s.campaigns.find((x) => x.id === campaignId);
  if (!c) return;
  s.recipients = s.recipients.filter((r) => r.campaign_id !== campaignId);
  const plan: [string, string | null][] = [
    ["replied", "read"],
    ["replied", "read"],
    ["delivered", "delivered"],
    ["sent", "sent"],
    ["sent", "sent"],
    ["sent", "sent"],
    ["sent", "sent"],
    ["scheduled", null],
    ["scheduled", null],
    ["scheduled", null],
    ["scheduled", null],
    ["scheduled", null],
  ];
  plan.forEach(([status, ms], i) => {
    const sentAt = ms ? Date.now() - (8 - i) * HOUR + 10 * 60_000 : null;
    const sendAt = ms ? sentAt : Date.now() + (i - 6) * HOUR;
    s.recipients.push(
      newRecipient(c, {
        id: `${campaignId}-r${i + 1}`,
        company_id: i === 0 ? "42" : `k${i + 1}`,
        company_name: FAKE_COMPANIES[i] ?? `شركة ${i + 1}`,
        contact_id: i === 0 ? "9" : `p${i + 1}`,
        contact_name: i === 0 ? "محمد العتيبي" : `جهة اتصال ${i + 1}`,
        channel_id: i === 0 ? "ch9" : `chx${i + 1}`,
        phone: `+9665510000${String(i + 10)}`,
        wa_exists: true,
        variant_id: i % 3 === 2 ? "v2" : "v1",
        variant_label: i % 3 === 2 ? "B" : "A",
        rendered_text: `السلام عليكم، معك عبدالله من معمار (${i + 1}).`,
        preflight: { color: "green", reasons: [], planned_account_id: "wa1" },
        status,
        send_at: new Date(sendAt ?? Date.now()).toISOString(),
        message_id: ms ? `cm${i + 1}` : null,
        message_status: ms,
        sent_at: sentAt ? new Date(sentAt).toISOString() : null,
        conversation_id: i === 0 ? "77" : ms ? `cv${i + 1}` : null,
      }),
    );
  });
}

/** c2 (completed): read 5, replied 2, failed 1 plus two excluded companies (opted out, no mobile). */
export function seedCompletedRecipients(s: CampaignsState, campaignId = "c2") {
  const c = s.campaigns.find((x) => x.id === campaignId);
  if (!c) return;
  s.recipients = s.recipients.filter((r) => r.campaign_id !== campaignId);
  const rows: [string, string | null, string, string][] = [
    ["read", "read", "v1", "A"],
    ["read", "read", "v1", "A"],
    ["read", "read", "v2", "B"],
    ["read", "read", "v2", "B"],
    ["read", "read", "v1", "A"],
    ["replied", "read", "v1", "A"],
    ["replied", "read", "v2", "B"],
    ["failed", "failed", "v1", "A"],
  ];
  rows.forEach(([status, ms, vid, label], i) => {
    const at = new Date(Date.now() - (30 - i) * HOUR).toISOString();
    s.recipients.push(
      newRecipient(c, {
        id: `${campaignId}-r${i + 1}`,
        company_id: status === "failed" ? "46" : `j${i + 1}`,
        company_name: status === "failed" ? "مجموعة الأفق للتطوير" : (FAKE_COMPANIES[i] ?? `شركة ${i + 1}`),
        contact_name: `جهة اتصال ${i + 1}`,
        phone: `+9665520000${String(i + 10)}`,
        wa_exists: true,
        variant_id: vid,
        variant_label: label,
        rendered_text: "السلام عليكم، معك عبدالله من معمار.",
        preflight: { color: "green", reasons: [] },
        status,
        send_at: at,
        message_id: `dm${i + 1}`,
        message_status: ms,
        sent_at: at,
        conversation_id: `dv${i + 1}`,
      }),
    );
  });
  for (const [companyId, why] of [
    ["45", "opted_out"],
    ["47", "no_mobile"],
  ] as const) {
    s.recipients.push(
      newRecipient(c, {
        company_id: companyId,
        company_name: companyId === "45" ? "شركة سنام العقارية" : "شركة ركائز العقارية",
        status: "excluded",
        preflight: { color: "red", reasons: [reason(why)], excluded_reason: why },
      }),
    );
  }
}

/** c3 (review): rendered recipients — two green, one yellow (unverified), one red (link), one excluded. */
export function seedReviewCampaign(s: CampaignsState): Rec {
  const c = campaignRecord("c3", "حملة المراجعة — الرياض", "review", {
    created_at: isoAt(-30),
    template_id: "t3",
    template_name: "متابعة بعد 3 أيام",
    dedupe_days: 0,
    wa_account_ids: ["wa1"],
    window_start: null,
    window_end: null,
    stats_json: {
      audience: { total: 5, included: 4, excluded: 1, by_reason: { no_mobile: 1 } },
      plan: { planned: 4, capacity: 60, first_send_at: isoAt(60), last_send_at: isoAt(60 * 26) },
      render: { green: 2, yellow: 1, red: 1 },
    },
  });
  s.campaigns = [c, ...s.campaigns.filter((x) => x.id !== "c3")];
  s.recipients = s.recipients.filter((r) => r.campaign_id !== "c3");
  const row = (id: string, extra: Rec) =>
    s.recipients.push(newRecipient(c, { id, variant_label: null, preflight: { color: "green", reasons: [], planned_account_id: "wa1" }, ...extra }));
  row("g1", {
    company_id: "42",
    company_name: "شركة ريحان العقارية",
    contact_id: "9",
    contact_name: "محمد العتيبي",
    channel_id: "ch9",
    phone: "+966551112222",
    wa_exists: true,
    rendered_text: "الأستاذ محمد، أتابع معكم رسالتي السابقة بخصوص شركة ريحان العقارية.",
    send_at: isoAt(60),
  });
  row("g2", {
    company_id: "44",
    company_name: "شركة اختبار",
    contact_id: "11",
    contact_name: "اختبار واتساب",
    channel_id: "ch11",
    phone: "+966500000001",
    wa_exists: true,
    rendered_text: "الأستاذ اختبار، أتابع معكم رسالتي السابقة بخصوص شركة اختبار.",
    send_at: isoAt(60 * 8),
  });
  row("y1", {
    company_id: "46",
    company_name: "مجموعة الأفق للتطوير",
    contact_id: "13",
    contact_name: "نورة الشهري",
    channel_id: "ch13",
    phone: "+966554445555",
    wa_exists: null,
    rendered_text: "الأستاذة نورة، أتابع معكم رسالتي السابقة بخصوص مجموعة الأفق للتطوير.",
    preflight: { color: "yellow", reasons: [reason("unverified")], planned_account_id: "wa1" },
    send_at: isoAt(60 * 20),
  });
  row("r1", {
    company_id: "43",
    company_name: "شركة باحة المشاريع",
    contact_id: "10",
    contact_name: "سارة القحطاني",
    channel_id: "ch10",
    phone: "+966552223333",
    wa_exists: true,
    rendered_text: "الأستاذة سارة، تفاصيل العرض هنا: https://memar.example/offer",
    preflight: { color: "red", reasons: [reason("link_not_allowed")], planned_account_id: "wa1" },
    send_at: isoAt(60 * 26),
  });
  row("x1", {
    company_id: "47",
    company_name: "شركة ركائز العقارية",
    status: "excluded",
    preflight: { color: "red", reasons: [reason("no_mobile")], excluded_reason: "no_mobile" },
  });
  return c;
}

// --- handler -------------------------------------------------------------------------------------------------

export const handleCampaigns: Handler = async (ctx: Ctx) => {
  const s = ctx.wa.campaignsArea;
  const { method, body } = ctx;

  if (ctx.path === "/api/campaigns" && method === "GET") {
    const status = ctx.qa("status").flatMap((x) => x.split(","));
    const items = (status.length ? s.campaigns.filter((c) => status.includes(str(c.status))) : s.campaigns)
      .slice()
      .sort((a, b) => Date.parse(str(b.created_at)) - Date.parse(str(a.created_at)));
    return ctx.reply(200, paginate(ctx, items.map((c) => campaignOut(ctx, c))));
  }
  if (ctx.path === "/api/campaigns" && method === "POST") {
    if (!str(body.name).trim()) return ctx.fail(422, "validation_error", "اسم الحملة مطلوب");
    const c = campaignRecord(nextId("c"), str(body.name).trim(), "draft", {
      template_id: null,
      template_name: null,
      window_start: null,
      window_end: null,
      wa_account_ids: [],
      min_gap_seconds: null,
      jitter_pct: null,
      dedupe_days: null,
      launched_at: null,
      launched_by: null,
      created_at: nowIso(),
      updated_at: nowIso(),
    });
    const refused = await applyPatch(ctx, c, body);
    if (refused) return refused;
    s.campaigns.unshift(c);
    return ctx.reply(201, campaignOut(ctx, c));
  }

  const m = ctx.match(/^\/api\/campaigns\/([^/]+)(?:\/(.+))?$/);
  if (!m) return false;
  const [cid, sub = ""] = m;
  const c = s.campaigns.find((x) => x.id === cid);
  if (!c) return ctx.fail(404, "not_found", "الحملة غير موجودة", { id: cid });
  const rows = recipientsOf(s, c.id);
  const editable = EDITABLE.includes(str(c.status));
  const locked = () => ctx.fail(409, "campaign_locked", "لا يمكن تعديل حملة بعد إطلاقها", { status: c.status });

  if (sub === "") {
    if (method === "GET") return ctx.reply(200, campaignOut(ctx, c));
    if (method === "PATCH") return (await applyPatch(ctx, c, body)) ?? ctx.reply(200, campaignOut(ctx, c));
    if (method === "DELETE") {
      // Only draft/review/aborted/completed can be deleted (sent messages stay in the inbox).
      if (["running", "paused", "scheduled"].includes(str(c.status))) {
        return ctx.fail(409, "campaign_active", "الحملة نشطة؛ ألغِها أولاً ثم احذفها", { status: c.status });
      }
      s.campaigns = s.campaigns.filter((x) => x !== c);
      s.recipients = s.recipients.filter((r) => r.campaign_id !== c.id);
      return ctx.reply(204);
    }
  }

  if (sub === "audience" && method === "POST") {
    if (!editable) return locked();
    const filter = (body.filter as Rec | undefined) ?? {};
    const result = buildRecipients(ctx, c, companyIdsFor(ctx, filter));
    c.audience_filter_json = filter;
    c.status = "draft";
    bumpStats(c, { audience: result });
    return ctx.reply(200, result);
  }

  if (sub === "plan" && method === "POST") {
    if (!editable) return locked();
    const refused = await applyPatch(ctx, c, body);
    if (refused) return refused;
    if (!c.window_end) return ctx.fail(422, "invalid_window", "حدد نهاية النافذة الزمنية");
    const start = Math.max(c.window_start ? Date.parse(str(c.window_start)) : Date.now(), Date.now());
    const end = Date.parse(str(c.window_end));
    if (end <= start) return ctx.fail(422, "invalid_window", "نهاية النافذة يجب أن تكون بعد بدايتها وبعد الآن");
    const accounts = accountsOf(ctx, c);
    if (!accounts.length) return ctx.fail(409, "no_accounts", "أضف حساب واتساب أولاً");
    const targets = rows.filter((r) => r.status === "pending" || r.status === "approved");
    if (!targets.length) return ctx.fail(409, "no_recipients", "لا يوجد مستلمون؛ حدد الجمهور أولاً");
    const perMinute = s.minutesPerRecipient / accounts.length;
    const capacity = Math.floor((end - start) / 60_000 / perMinute);
    if (targets.length > capacity) {
      const suggested = new Date(start + Math.ceil(targets.length * perMinute + 1) * 60_000).toISOString();
      return ctx.fail(409, "window_too_small", "النافذة الزمنية لا تتسع لعدد المستلمين وفق سياسة الإرسال الآمن", {
        needed: targets.length,
        capacity,
        suggested_window_end: suggested,
      });
    }
    const span = end - start;
    const hours: Record<string, number> = {};
    const days: Record<string, number> = {};
    const perAccount: Record<string, number> = {};
    const slots = targets.map((r, k) => {
      const t = Math.round(start + ((k + 0.5) * span) / targets.length);
      const account = str(accounts[k % accounts.length]?.id);
      r.send_at = new Date(t).toISOString();
      r.preflight = { ...pf(r), planned_account_id: account };
      hours[localHour(t)] = (hours[localHour(t)] ?? 0) + 1;
      days[localDay(t)] = (days[localDay(t)] ?? 0) + 1;
      perAccount[account] = (perAccount[account] ?? 0) + 1;
      return t;
    });
    const first = new Date(Math.min(...slots)).toISOString();
    const last = new Date(Math.max(...slots)).toISOString();
    bumpStats(c, { plan: { planned_at: nowIso(), planned: targets.length, capacity, first_send_at: first, last_send_at: last } });
    return ctx.reply(200, {
      planned: targets.length,
      capacity,
      window_start: new Date(start).toISOString(),
      window_end: new Date(end).toISOString(),
      first_send_at: first,
      last_send_at: last,
      min_gap_seconds: Number(c.min_gap_seconds ?? 90),
      jitter_pct: Number(c.jitter_pct ?? 40),
      buckets: {
        hours: Object.entries(hours)
          .sort()
          .map(([start_, count]) => ({ start: start_, count })),
        days: Object.entries(days)
          .sort()
          .map(([day, count]) => ({ day, count })),
      },
      accounts: Object.entries(perAccount).map(([id, count]) => ({ id, count })),
    });
  }

  if (sub === "render" && method === "POST") {
    if (!editable) return locked();
    const t = ctx.wa.templates.find((x) => x.id === c.template_id);
    if (!t) return ctx.fail(409, "no_template", "اختر قالباً للحملة أولاً");
    const variants = (t.variants as Rec[]) ?? [];
    const weighted = variants.flatMap((v) => Array.from({ length: Math.max(0, Number(v.weight ?? 1)) }, () => v));
    const needsHook = c.personalization_mode !== "variables" || Boolean(t.requires_ai_hook);
    const colors = { green: 0, yellow: 0, red: 0 };
    rows
      .filter((r) => r.status === "pending" || r.status === "approved")
      .forEach((r, k) => {
        const v = weighted.length ? weighted[k % weighted.length] : null;
        const company = ctx.wa.companies.find((x) => x.id === r.company_id);
        const hook = needsHook ? `لاحظنا مشروعكم الجديد في ${str(company?.city) || "المملكة"}.` : null;
        const out = renderBody(ctx, str(v?.body ?? t.body), str(r.company_id), (r.contact_id as string | null) ?? null, k, hook);
        const previous = r.rendered_text;
        r.rendered_text = out.text ?? null;
        r.ai_hook = hook;
        r.variant_id = v?.id ?? null;
        r.variant_label = v?.label ?? null;
        const missing = (out.missing_variables as string[]) ?? [];
        const extra = missing.length ? [{ ...reason("missing_variables"), detail: { names: missing } }] : [];
        setPreflight(r, checkRecipient(ctx, c, r, extra), {
          render: { template_id: t.id, variant_id: v?.id ?? null, variant_label: v?.label ?? null, seed: `${str(c.seed)}:${str(r.id)}` },
        });
        const color = str(pf(r).color) as keyof typeof colors;
        colors[color] += 1;
        if (r.status === "approved" && (previous !== r.rendered_text || color === "red")) r.status = "pending";
        if (c.approval_mode === "review_flagged" && color === "green" && r.status === "pending") r.status = "approved";
        r.updated_at = nowIso();
      });
    if (c.status === "draft") c.status = "review";
    bumpStats(c, { render: { rendered_at: nowIso(), ...colors } });
    if (s.renderGate) await s.renderGate.wait;
    const counts = countsOf(s, c);
    return ctx.reply(200, { rendered: colors.green + colors.yellow + colors.red, ...colors, approved: Number(counts.approved ?? 0), counts });
  }

  if (sub === "recipients" && method === "GET") {
    const status = ctx.qa("status").flatMap((x) => x.split(","));
    const color = ctx.qa("color").flatMap((x) => x.split(","));
    const items = rows
      .filter((r) => !status.length || status.includes(str(r.status)))
      .filter((r) => !color.length || color.includes(str(pf(r).color)))
      .sort((a, b) => {
        const x = a.send_at ? Date.parse(str(a.send_at)) : Infinity;
        const y = b.send_at ? Date.parse(str(b.send_at)) : Infinity;
        return x === y ? str(a.id).localeCompare(str(b.id)) : x - y;
      });
    return ctx.reply(200, paginate(ctx, items.map(recipientOut)));
  }

  const rm = /^recipients\/([^/]+)$/.exec(sub);
  if (rm && method === "PATCH") {
    const r = rows.find((x) => x.id === decodeURIComponent(rm[1] ?? ""));
    if (!r) return ctx.fail(404, "not_found", "المستلم غير موجود");
    if (typeof body.rendered_text === "string") {
      if (!editable) return locked();
      if (!["pending", "approved", "excluded"].includes(str(r.status))) return ctx.fail(409, "recipient_locked", "لا يمكن تعديل نص رسالة مجدولة أو مرسلة");
      r.rendered_text = body.rendered_text.trim();
      const render = { ...((pf(r).render as Rec) ?? {}), edited: true, edited_by: "1", edited_at: nowIso() };
      setPreflight(r, checkRecipient(ctx, c, r), { render });
      if (r.status === "approved") r.status = "pending";
    }
    if (body.status === "approved") {
      if (!editable) return locked();
      if (!["pending", "approved", "excluded"].includes(str(r.status))) return ctx.fail(409, "recipient_locked", "حالة المستلم لا تسمح بالاعتماد");
      if (!r.rendered_text) return ctx.fail(409, "not_rendered", "ولّد النص قبل الاعتماد");
      if (pf(r).color === "red") return ctx.fail(409, "preflight_red", "لا يمكن اعتماد مستلم بإشارة حمراء", pf(r).reasons);
      r.status = "approved";
    } else if (body.status === "excluded") {
      if (SENT.includes(str(r.status)) || r.status === "failed") return ctx.fail(409, "recipient_locked", "الرسالة أُرسلت بالفعل");
      r.status = "excluded";
      r.preflight = { ...pf(r), excluded_reason: pf(r).excluded_reason ?? "manual" };
    } else if (body.status === "pending") {
      if (!editable) return locked();
      if (r.status === "approved" || r.status === "excluded") r.status = "pending";
    }
    r.updated_at = nowIso();
    return ctx.reply(200, recipientOut(r));
  }

  if (sub === "approve-all-green" && method === "POST") {
    if (!editable) return locked();
    let approved = 0;
    for (const r of rows) {
      if (r.status === "pending" && pf(r).color === "green" && r.rendered_text) {
        r.status = "approved";
        r.updated_at = nowIso();
        approved += 1;
      }
    }
    return ctx.reply(200, { approved, counts: countsOf(s, c) });
  }

  if (sub === "launch" && method === "POST") {
    if (!editable) return locked();
    const pending = rows.filter((r) => r.status === "pending");
    if (pending.length) return ctx.fail(409, "pending_recipients", "راجع كل المستلمين قبل الإطلاق", { pending: pending.length });
    const approved = rows.filter((r) => r.status === "approved");
    if (!approved.length) return ctx.fail(409, "no_recipients", "لا يوجد مستلمون معتمدون");
    if (!accountsOf(ctx, c).some((a) => a.status === "connected")) {
      return ctx.fail(409, "no_connected_account", "لا يوجد حساب واتساب متصل لهذه الحملة");
    }
    approved.forEach((r, k) => {
      if (!r.send_at || Date.parse(str(r.send_at)) < Date.now() - 60_000) r.send_at = new Date(Date.now() + (k + 1) * 5 * 60_000).toISOString();
      r.status = "scheduled";
      r.updated_at = nowIso();
    });
    c.status = "running";
    c.launched_at = nowIso();
    c.launched_by = "1";
    bumpStats(c, { launched_count: approved.length, pause_reason: null, pause_reason_ar: null });
    return ctx.reply(200, campaignOut(ctx, c));
  }

  if (sub === "pause" && method === "POST") {
    if (c.status !== "running") return ctx.fail(409, "invalid_state", "الحملة ليست قيد التشغيل", { status: c.status });
    c.status = "paused";
    bumpStats(c, { pause_reason: "manual", pause_reason_ar: "إيقاف يدوي", paused_at: nowIso() });
    return ctx.reply(200, campaignOut(ctx, c));
  }
  if (sub === "resume" && method === "POST") {
    if (c.status !== "paused") return ctx.fail(409, "invalid_state", "الحملة ليست متوقفة مؤقتاً", { status: c.status });
    let replanned = 0;
    for (const r of rows) {
      if (r.status === "scheduled" && r.send_at && Date.parse(str(r.send_at)) < Date.now()) {
        replanned += 1;
        r.send_at = new Date(Date.now() + replanned * 90_000).toISOString();
      }
    }
    c.status = "running";
    bumpStats(c, { pause_reason: null, pause_reason_ar: null, pause_detail: null });
    return ctx.reply(200, { campaign: campaignOut(ctx, c), replanned });
  }
  if (sub === "abort" && method === "POST") {
    if (c.status === "completed" || c.status === "aborted") return ctx.fail(409, "invalid_state", "الحملة منتهية بالفعل", { status: c.status });
    for (const r of rows) if (["pending", "approved", "scheduled"].includes(str(r.status))) r.status = "skipped";
    c.status = "aborted";
    bumpStats(c, { aborted_at: nowIso() });
    return ctx.reply(200, campaignOut(ctx, c));
  }
  if (sub === "send-next-now" && method === "POST") {
    if (c.status !== "running") return ctx.fail(409, "invalid_state", "الحملة ليست قيد التشغيل", { status: c.status });
    if (s.killSwitch) return ctx.fail(409, "kill_switch", "مفتاح الإيقاف الطارئ مفعّل");
    const next = rows
      .filter((r) => r.status === "scheduled")
      .sort((a, b) => Date.parse(str(a.send_at)) - Date.parse(str(b.send_at)))[0];
    if (!next) return ctx.fail(409, "nothing_scheduled", "لا توجد رسائل مجدولة");
    const account = ctx.wa.accounts.find((a) => a.id === (pf(next).planned_account_id ?? "wa1"));
    if (!account || account.status !== "connected") return ctx.fail(409, "wa_not_connected", "حساب واتساب غير متصل");
    if (s.sendNextMode === "unknown") {
      return ctx.reply(200, { sent: false, scheduled_send_id: `ss-${str(next.id)}`, unknown_delivery: true, error: "gateway_timeout", final: true });
    }
    if (s.sendNextMode === "fail") {
      return ctx.reply(200, { sent: false, scheduled_send_id: `ss-${str(next.id)}`, error: "fake-failure", final: false, consecutive_failures: 1 });
    }
    const messageId = nextId("m");
    next.status = "sent";
    next.message_id = messageId;
    next.message_status = "sent";
    next.sent_at = nowIso();
    next.send_at = nowIso();
    next.updated_at = nowIso();
    return ctx.reply(200, {
      sent: true,
      scheduled_send_id: `ss-${str(next.id)}`,
      message_id: messageId,
      wa_message_id: `WA-${messageId}`,
      unknown_delivery: false,
      error: null,
      final: true,
      consecutive_failures: 0,
    });
  }

  if (sub === "monitor" && method === "GET") {
    const now = Date.now();
    const planned: Record<string, number> = {};
    const sent: Record<string, number> = {};
    for (const r of rows) {
      if (r.send_at && !["excluded", "skipped", "pending"].includes(str(r.status))) {
        const k = localHour(Date.parse(str(r.send_at)));
        planned[k] = (planned[k] ?? 0) + 1;
      }
      if (r.sent_at && r.message_status !== "failed") {
        const k = localHour(Date.parse(str(r.sent_at)));
        sent[k] = (sent[k] ?? 0) + 1;
      }
    }
    const hours = [...new Set([...Object.keys(planned), ...Object.keys(sent)])].sort();
    const scheduled = rows.filter((r) => r.status === "scheduled").sort((a, b) => Date.parse(str(a.send_at)) - Date.parse(str(b.send_at)));
    const stats = (c.stats_json as Rec) ?? {};
    const today = (id: unknown) => rows.filter((r) => r.sent_at && pf(r).planned_account_id === id && now - Date.parse(str(r.sent_at)) < 24 * HOUR).length;
    return ctx.reply(200, {
      campaign: { id: c.id, name: c.name, status: c.status },
      status: c.status,
      pause_reason: stats.pause_reason ?? null,
      pause_reason_ar: stats.pause_reason_ar ?? null,
      kill_switch: s.killSwitch,
      counts: countsOf(s, c),
      remaining: scheduled.length,
      next_sends: scheduled.slice(0, 10).map((r) => ({
        scheduled_send_id: `ss-${str(r.id)}`,
        recipient_id: r.id,
        company_name: r.company_name,
        send_at: r.send_at,
        wa_account_id: pf(r).planned_account_id ?? "wa1",
        // A suspected opt-out holds the person's sends (`preflight.hold`): status "held".
        status: pf(r).hold ? "held" : "scheduled",
        attempts: 0,
        last_error: pf(r).hold ? "suspected_opt_out" : null,
        overdue: Date.parse(str(r.send_at)) < now,
      })),
      timeline: hours.map((hour) => ({ hour, planned: planned[hour] ?? 0, sent: sent[hour] ?? 0 })),
      recent: rows
        .filter((r) => r.message_id)
        .sort((a, b) => Date.parse(str(b.sent_at)) - Date.parse(str(a.sent_at)))
        .slice(0, 20)
        .map((r) => ({
          at: r.sent_at,
          message_id: r.message_id,
          conversation_id: r.conversation_id ?? null,
          company_name: r.company_name,
          status: r.message_status,
          recipient_status: r.status,
          error: r.message_status === "failed" ? "fake-failure" : null,
        })),
      accounts: accountsOf(ctx, c).map((a) => ({
        id: a.id,
        label: a.label,
        status: a.status,
        sends_today: Number(a.sends_today ?? 0) + today(a.id),
        cap_today: Number(a.cap_today ?? 15),
        consecutive_failures: 0,
      })),
    });
  }

  if (sub === "results" && method === "GET") {
    const byVariant = new Map<string, Rec[]>();
    for (const r of rows) {
      const k = str(r.variant_id);
      byVariant.set(k, [...(byVariant.get(k) ?? []), r]);
    }
    const variants = [...byVariant.entries()]
      .map(([vid, items]) => ({ variant_id: vid || null, label: str(items[0]?.variant_label) || "الأساسي", ...funnel(items) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const excluded: Record<string, number> = {};
    for (const r of rows) {
      if (r.status !== "excluded") continue;
      const why = str(pf(r).excluded_reason) || "manual";
      excluded[why] = (excluded[why] ?? 0) + 1;
    }
    return ctx.reply(200, { campaign: { id: c.id, name: c.name, status: c.status }, funnel: funnel(rows), by_variant: variants, excluded, counts: countsOf(s, c) });
  }

  if (sub === "rerun-excluded" && method === "POST") {
    const ids = [...new Set(rows.filter((r) => (r.status === "excluded" || r.status === "failed") && r.company_id).map((r) => str(r.company_id)))];
    if (!ids.length) return ctx.fail(409, "nothing_to_rerun", "لا يوجد مستلمون مستبعدون أو فاشلون");
    const fresh = campaignRecord(nextId("c"), `${str(c.name)} — إعادة`, "draft", {
      template_id: c.template_id,
      personalization_mode: c.personalization_mode,
      approval_mode: c.approval_mode,
      business_hours_json: c.business_hours_json,
      wa_account_ids: c.wa_account_ids,
      daily_cap: c.daily_cap,
      min_gap_seconds: c.min_gap_seconds,
      jitter_pct: c.jitter_pct,
      no_links_first: c.no_links_first,
      dedupe_days: c.dedupe_days,
      window_start: null,
      window_end: null,
      launched_at: null,
      launched_by: null,
      created_at: nowIso(),
      updated_at: nowIso(),
    });
    s.campaigns.unshift(fresh);
    const result = buildRecipients(ctx, fresh, ids);
    fresh.audience_filter_json = { company_ids: ids, rerun_of: c.id };
    bumpStats(fresh, { audience: result, rerun_of: c.id });
    return ctx.reply(201, campaignOut(ctx, fresh));
  }

  return false;
};
