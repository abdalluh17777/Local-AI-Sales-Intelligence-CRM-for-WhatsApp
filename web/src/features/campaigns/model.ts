// Non-component helpers of the campaigns screens: Riyadh datetime-local conversion, wizard step state, counters,
// reason labels, chart labels and the audience picker's selection.

import { ct } from "@/features/campaigns/i18n";
import type { CompanyBrief } from "@/features/companies/api";
import type { Company } from "@/features/shared-crm/types";
import { flagLabel } from "@/features/shared-wa/i18n";
import type { Campaign, PreflightReason } from "@/features/shared-wa/types";
import { LOCALE, TIME_ZONE } from "@/lib/format";

/** The audience picker's ticked companies by id (insertion order = the order they were picked). */
export type Selection = Record<string, CompanyBrief>;

/** A grid row (GET /api/companies) as a brief row (POST /api/companies/brief). */
export function toBrief(c: Company): CompanyBrief {
  return {
    id: c.id,
    name: c.name,
    city: c.city,
    audit_class: c.audit_class,
    fit_score: c.fit_score,
    lifecycle_stage: c.lifecycle_stage,
    is_archived: c.is_archived,
    last_contact_at: c.last_contact_at ?? null,
  };
}

export function toSelection(items: CompanyBrief[]): Selection {
  return Object.fromEntries(items.map((c) => [c.id, c]));
}

const arabic = new Intl.Collator("ar");

/** Best fit first (the audience's order), then by name. */
export function byFit(x: CompanyBrief, y: CompanyBrief): number {
  return (y.fit_score ?? -1) - (x.fit_score ?? -1) || arabic.compare(x.name, y.name);
}

export const STEP_COUNT = 6;

/** Recipient statuses that mean "the message left" (a reply or opt-out implies a send). */
export const SENT_STATUSES = ["sent", "delivered", "read", "replied", "opted_out"] as const;

/** Statuses shown as progress bars on the monitor, in pipeline order. */
export const PROGRESS_STATUSES = [
  "approved",
  "scheduled",
  "sent",
  "delivered",
  "read",
  "replied",
  "failed",
  "opted_out",
  "skipped",
  "pending",
  "excluded",
] as const;

export const CAMPAIGN_STATUSES = ["draft", "review", "scheduled", "running", "paused", "completed", "aborted"] as const;

export const EDITABLE_STATUSES = ["draft", "review"];

export const AUDIT_CLASSES = ["A1", "A2", "B", "C", "E", "X"] as const;

export type Counts = Record<string, number | undefined>;

export function count(counts: Counts | null | undefined, ...keys: string[]): number {
  if (!counts) return 0;
  return keys.reduce((sum, k) => sum + (counts[k] ?? 0), 0);
}

export const sentCount = (counts: Counts | null | undefined) => count(counts, ...SENT_STATUSES);

/** Comma-separated ids from a query parameter ("42,43" → ["42","43"]), de-duplicated. */
export function parseIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
}

/** Arabic text of a pre-flight / exclusion reason: the server's message when present, else our map. A dropped AI
 *  hook (`ai_hook_dropped`) also names its flags («دون مصدر من الذاكرة»، «رقم غير موثق: 300»); proofreading
 *  suggestions (`proofread_changes`) list what to change («جدًا» بدل «مرة»). */
export function reasonText(r: PreflightReason | string): string {
  if (typeof r === "string") return ct.reasons[r] ?? r;
  const text = r.message_ar || ct.reasons[r.code] || r.code;
  const detail = (r as { detail?: unknown }).detail;
  const info = detail && typeof detail === "object" ? (detail as { flags?: unknown; changes?: unknown }) : {};
  if (r.code === "ai_hook_dropped" && Array.isArray(info.flags) && info.flags.length)
    return `${text} (${info.flags.filter((f): f is string => typeof f === "string").map(flagLabel).join("، ")})`;
  if (r.code === "proofread_changes" && Array.isArray(info.changes) && info.changes.length) {
    const edits = info.changes.flatMap((c: unknown) => {
      if (!c || typeof c !== "object") return [];
      const { from, to } = c as { from?: unknown; to?: unknown };
      if (typeof from !== "string" || typeof to !== "string") return [];
      return [from && to ? ct.proofreadEdit(to, from) : to ? ct.proofreadAdd(to) : ct.proofreadDrop(from)];
    });
    if (edits.length) return `${text}: ${edits.join("، ")}`;
  }
  return text;
}

// --- stats_json --------------------------------------------------------------------------------------------

export interface AudienceSummary {
  total: number;
  included: number;
  excluded: number;
  by_reason: Record<string, number>;
}

export interface PlanSummary {
  planned?: number;
  capacity?: number;
  first_send_at?: string | null;
  last_send_at?: string | null;
  planned_at?: string;
}

export interface RenderSummary {
  green?: number;
  yellow?: number;
  red?: number;
  rendered_at?: string;
}

function statsObject<T>(c: Campaign | undefined, key: string): T | null {
  const stats = c?.stats_json;
  const v = stats?.[key];
  return v && typeof v === "object" ? (v as T) : null;
}

export const audienceOf = (c: Campaign | undefined) => statsObject<AudienceSummary>(c, "audience");
export const planOf = (c: Campaign | undefined) => statsObject<PlanSummary>(c, "plan");
export const renderOf = (c: Campaign | undefined) => statsObject<RenderSummary>(c, "render");

// --- wizard steps -------------------------------------------------------------------------------------------

export interface StepState {
  n: number;
  unlocked: boolean;
  complete: boolean;
}

/** Which steps are reachable and done, from what the server already holds for the draft. */
export function wizardSteps(c: Campaign | undefined, current: number): StepState[] {
  const counts = c?.counts;
  const included = count(counts, "pending", "approved");
  const hasAudience = Boolean(c && (count(counts, "total") > 0 || audienceOf(c)));
  const hasTemplate = Boolean(c?.template_id);
  const hasPlan = Boolean(planOf(c));
  const rendered = Boolean(renderOf(c)) || c?.status === "review";
  const unlocked = [
    true,
    hasAudience,
    hasAudience && hasTemplate,
    hasAudience && hasTemplate,
    hasAudience && hasTemplate && hasPlan,
    hasAudience && hasTemplate && hasPlan && rendered,
  ];
  const complete = [
    hasAudience && included > 0,
    hasTemplate,
    hasTemplate && (hasPlan || rendered || current > 3),
    hasPlan,
    rendered && count(counts, "pending") === 0 && count(counts, "approved") > 0,
    false,
  ];
  return unlocked.map((u, i) => ({ n: i + 1, unlocked: u, complete: Boolean(complete[i]) }));
}

/** Step from `?step=` clamped to 1..6 (and to the last unlocked step). */
export function clampStep(raw: string | null, steps: StepState[]): number {
  const n = Math.min(STEP_COUNT, Math.max(1, Number(raw) || 1));
  let last = 1;
  for (const s of steps) if (s.unlocked) last = s.n;
  return Math.min(n, last);
}

// --- Riyadh datetime-local -------------------------------------------------------------------------------------

const partsFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function zoned(d: Date): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const p: Record<string, number> = {};
  for (const part of partsFmt.formatToParts(d)) if (part.type !== "literal") p[part.type] = Number(part.value);
  return { y: p.year ?? 0, mo: p.month ?? 1, d: p.day ?? 1, h: p.hour ?? 0, mi: p.minute ?? 0, s: p.second ?? 0 };
}

/** Offset of Asia/Riyadh from UTC at `d`, in milliseconds (UTC+3, no DST; computed so the code stays generic). */
function offsetMs(d: Date): number {
  const z = zoned(d);
  return Date.UTC(z.y, z.mo - 1, z.d, z.h, z.mi, z.s) - Math.floor(d.getTime() / 1000) * 1000;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** ISO instant → "YYYY-MM-DDTHH:mm" in Riyadh time (value of an <input type="datetime-local">). */
export function toRiyadhInput(value: string | Date | null | undefined): string {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const z = zoned(d);
  return `${z.y}-${pad(z.mo)}-${pad(z.d)}T${pad(z.h)}:${pad(z.mi)}`;
}

/** "YYYY-MM-DDTHH:mm" read as Riyadh time → ISO instant (UTC), or null when invalid. */
export function fromRiyadhInput(local: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local);
  if (!m) return null;
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  const utc = guess - offsetMs(new Date(guess));
  return new Date(utc).toISOString();
}

/** Default window: start = now rounded up to 5 minutes, end = start + 2 days. */
export function defaultWindow(now = Date.now()): { start: string; end: string } {
  const step = 5 * 60_000;
  const start = Math.ceil(now / step) * step;
  return { start: new Date(start).toISOString(), end: new Date(start + 2 * 86_400_000).toISOString() };
}

// --- chart labels ---------------------------------------------------------------------------------------------

const hourFmt = new Intl.DateTimeFormat(LOCALE, {
  calendar: "gregory",
  timeZone: TIME_ZONE,
  day: "numeric",
  month: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dayFmt = new Intl.DateTimeFormat(LOCALE, {
  calendar: "gregory",
  timeZone: TIME_ZONE,
  weekday: "short",
  day: "numeric",
  month: "numeric",
});

/** "3/10، 14:00" for an hour bucket (local ISO with offset). */
export function hourLabel(value: string): string {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : hourFmt.format(d);
}

/** "الجمعة، 3/10" for a day bucket ("2026-10-03"). */
export function dayLabel(value: string): string {
  const d = new Date(`${value}T12:00:00+03:00`);
  return Number.isNaN(d.getTime()) ? value : dayFmt.format(d);
}

/** Axis tick for an hour bucket in Latin characters only ("03/10 14:00"): chart SVGs are LTR, so Arabic punctuation
 * would be reordered by the bidi algorithm. The full Arabic label stays in the tooltip and the table view. */
export function hourTick(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const z = zoned(d);
  return `${pad(z.d)}/${pad(z.mo)} ${pad(z.h)}:${pad(z.mi)}`;
}

/** Axis tick for a day bucket ("2026-10-03" → "03/10"). */
export function dayTick(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return m ? `${m[3]}/${m[2]}` : value;
}
