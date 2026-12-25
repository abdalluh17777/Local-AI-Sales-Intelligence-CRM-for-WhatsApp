// CRM-specific formatting on top of src/lib/format.ts: Saudi riyals, Riyadh wall-clock values for
// <input type="datetime-local"> / <input type="date">, Riyadh calendar days (weeks start on Sunday).

import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

import { crm } from "@/features/shared-crm/i18n";
import { formatNumber, TIME_ZONE } from "@/lib/format";

const sarFmt = new Intl.NumberFormat("ar-SA-u-nu-latn", { maximumFractionDigits: 2, minimumFractionDigits: 0 });

/** "12,500 ر.س" (Western digits). Null → "—". */
export function formatSar(value: number | null | undefined, opts: { compact?: boolean } = {}): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  if (opts.compact && Math.abs(value) >= 1_000_000)
    return `${formatNumber(Math.round(value / 100_000) / 10)} م ${crm.money.sar}`;
  if (opts.compact && Math.abs(value) >= 10_000)
    return `${formatNumber(Math.round(value / 100) / 10)} ألف ${crm.money.sar}`;
  return `${sarFmt.format(value)} ${crm.money.sar}`;
}

function valid(d: Date) {
  return !Number.isNaN(d.getTime());
}

/** ISO instant → "YYYY-MM-DDTHH:mm" in Riyadh time (value of a datetime-local input). */
export function toRiyadhInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return valid(d) ? formatInTimeZone(d, TIME_ZONE, "yyyy-MM-dd'T'HH:mm") : "";
}

/** "YYYY-MM-DDTHH:mm" read as Riyadh wall-clock time → ISO instant (UTC). Empty → null. */
export function fromRiyadhInput(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = fromZonedTime(value.length === 10 ? `${value}T09:30` : value, TIME_ZONE);
  return valid(d) ? d.toISOString() : null;
}

/** Calendar day of an instant in Riyadh: "YYYY-MM-DD". */
export function riyadhDay(value: string | number | Date = new Date()): string {
  const d = value instanceof Date ? value : new Date(value);
  return valid(d) ? formatInTimeZone(d, TIME_ZONE, "yyyy-MM-dd") : "";
}

/** "YYYY-MM-DD" + n days (pure calendar arithmetic, no time zone involved). */
export function addDays(day: string, n: number): string {
  const [y = 1970, m = 1, d = 1] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Weekday of a "YYYY-MM-DD" day: 0 = Sunday … 6 = Saturday. */
export function weekday(day: string): number {
  const [y = 1970, m = 1, d = 1] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Sunday that starts the week containing `day` (DESIGN 4.9: weeks start on Sunday). */
export function weekStart(day: string): string {
  return addDays(day, -weekday(day));
}

/** Riyadh midnight of "YYYY-MM-DD" as an ISO instant. */
export function riyadhMidnight(day: string): string {
  return fromZonedTime(`${day}T00:00:00`, TIME_ZONE).toISOString();
}

/** Short day label "الأحد 5 أكتوبر" for a "YYYY-MM-DD" day. */
export function formatDayLabel(day: string, opts: { weekday?: boolean } = { weekday: true }): string {
  const d = fromZonedTime(`${day}T12:00:00`, TIME_ZONE);
  return new Intl.DateTimeFormat("ar-SA-u-nu-latn", {
    calendar: "gregory",
    timeZone: TIME_ZONE,
    weekday: opts.weekday ? "long" : undefined,
    day: "numeric",
    month: "short",
  }).format(d);
}

export type SnoozePreset = "hour" | "tomorrow" | "3days";

/** Snooze targets: +1 hour, tomorrow 09:30 Riyadh, +3 days (same time). */
export function snoozeUntil(preset: SnoozePreset, now = new Date()): string {
  if (preset === "hour") return new Date(now.getTime() + 3600_000).toISOString();
  if (preset === "3days") return new Date(now.getTime() + 3 * 86400_000).toISOString();
  return fromZonedTime(`${addDays(riyadhDay(now), 1)}T09:30:00`, TIME_ZONE).toISOString();
}

/** Builds a query object from URLSearchParams, keeping repeated keys as arrays. */
export function paramsToQuery(params: URLSearchParams, keys: readonly string[]): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const k of keys) {
    const all = params.getAll(k).filter(Boolean);
    if (all.length === 1) out[k] = all[0] as string;
    else if (all.length > 1) out[k] = all;
  }
  return out;
}

/** Query string for an export link from the same filter object (repeated keys for arrays). */
export function toQueryString(query: Record<string, string | number | boolean | string[] | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === null || v === undefined || v === "") continue;
    if (Array.isArray(v)) v.forEach((x) => p.append(k, x));
    else p.append(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** Value of a research_json key as display text (null/empty → null). */
export function researchText(research: Record<string, unknown> | null | undefined, ...keys: string[]): string | null {
  if (!research) return null;
  for (const k of keys) {
    const v = research[k];
    if (v === null || v === undefined) continue;
    const s = (
      typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v)
    ).trim();
    if (s && s !== "None" && s !== "null") return s;
  }
  return null;
}
