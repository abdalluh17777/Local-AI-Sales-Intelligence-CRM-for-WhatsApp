// Number and date formatting for data: Western digits (ar-SA with the Latin numbering system), Gregorian
// calendar, Asia/Riyadh time zone (DESIGN.md section 1). Arabic-Indic digits are only allowed in prose the user typed.

export const LOCALE = "ar-SA-u-nu-latn";
export const TIME_ZONE = "Asia/Riyadh";

const numberFmt = new Intl.NumberFormat(LOCALE);
const percentFmt = new Intl.NumberFormat(LOCALE, { style: "percent", maximumFractionDigits: 1 });
const dateTimeFmt = new Intl.DateTimeFormat(LOCALE, {
  calendar: "gregory",
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dateFmt = new Intl.DateTimeFormat(LOCALE, {
  calendar: "gregory",
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "short",
  day: "numeric",
});
const timeFmt = new Intl.DateTimeFormat(LOCALE, {
  calendar: "gregory",
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const relativeFmt = new Intl.RelativeTimeFormat("ar-u-nu-latn", { numeric: "auto" });

function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return numberFmt.format(value);
}

/** `ratio` is 0..1 (0.183 → "18.3%"). Values above 1 are treated as already being a percentage. */
export function formatPercent(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || Number.isNaN(ratio)) return "—";
  return percentFmt.format(ratio > 1 ? ratio / 100 : ratio);
}

export function formatDateTime(value: string | number | Date | null | undefined): string {
  const d = toDate(value);
  return d ? dateTimeFmt.format(d) : "—";
}

export function formatDate(value: string | number | Date | null | undefined): string {
  const d = toDate(value);
  return d ? dateFmt.format(d) : "—";
}

export function formatTime(value: string | number | Date | null | undefined): string {
  const d = toDate(value);
  return d ? timeFmt.format(d) : "—";
}

/** "منذ 5 دقائق", "أمس", … */
export function formatRelative(value: string | number | Date | null | undefined, now = Date.now()): string {
  const d = toDate(value);
  if (!d) return "—";
  const seconds = Math.round((d.getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 45) return relativeFmt.format(0, "second");
  if (abs < 3600) return relativeFmt.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return relativeFmt.format(Math.round(seconds / 3600), "hour");
  if (abs < 86400 * 30) return relativeFmt.format(Math.round(seconds / 86400), "day");
  return formatDate(d);
}

/** Elapsed time as "hh:mm" (shift badge and timers). */
export function formatElapsed(from: string | number | Date | null | undefined, now = Date.now()): string {
  const d = toDate(from);
  if (!d) return "00:00";
  const minutes = Math.max(0, Math.floor((now - d.getTime()) / 60000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Duration between two instants as "h:mm" ("—" when either is missing). */
export function formatDuration(
  from: string | number | Date | null | undefined,
  to: string | number | Date | null | undefined,
): string {
  const a = toDate(from);
  const b = toDate(to);
  if (!a || !b) return "—";
  return formatElapsed(a, b.getTime());
}
