import type { AiSettings, BrandSettings, BusinessHours, SendingPolicy } from "@/lib/api/contract";

// Defaults shown when a setting is missing on a fresh database (SPEC section 11). The API seeds the same values;
// these only fill the form until the first save.

export const DEFAULT_BRAND: BrandSettings = { company: "معمار", sender_name: "", signature: "" };

export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  days: [0, 1, 2, 3, 4], // Sunday–Thursday
  start: "09:30",
  end: "16:30",
  timezone: "Asia/Riyadh",
};

export const DEFAULT_SENDING_POLICY: SendingPolicy = {
  warmup: [
    { days: 7, cap: 15 },
    { days: 7, cap: 30 },
  ],
  steady_cap: 50,
  min_gap_seconds: 90,
  jitter_pct: 40,
  typing_min_s: 3,
  typing_max_s: 8,
  no_links_first: true,
  dedupe_days: 14,
  followup_after_read_days: 3,
  followup_after_send_days: 5,
  consecutive_failures_pause: 3,
  kill_switch: false,
};

export const DEFAULT_OPT_OUT_KEYWORDS: string[] = ["توقف", "لا أرغب", "إلغاء", "ازالة", "إزالة", "stop", "unsubscribe"];

/** Same defaults as the API (api/app/schemas/settings.py DEFAULT_OPT_OUT_PHRASES). */
export const DEFAULT_OPT_OUT_PHRASES: string[] = [
  "أوقفوا الرسائل",
  "أوقف الرسائل",
  "لا أرغب بالتواصل",
  "لا أرغب في التواصل",
  "لا أريد رسائل",
  "إزالة من القائمة",
  "الإزالة من القائمة",
  "إلغاء الاشتراك",
  "احذفوا رقمي",
  "إزالة رقمي",
  "unsubscribe",
  "remove me",
  "stop messaging",
];

export const DEFAULT_AI: AiSettings = {
  model: "crm-assistant",
  temperature_drafts: 0.7,
  temperature_structured: 0.2,
  think_on_triage: false,
  enabled: true,
  keep_loaded: true,
};

export const TIME_ZONES = ["Asia/Riyadh", "Asia/Dubai", "Asia/Kuwait", "Asia/Qatar", "Asia/Bahrain", "Africa/Cairo"];

/** Merge a stored setting over its defaults so a partial object never breaks a form. */
export function withDefaults<T extends object>(value: unknown, defaults: T): T {
  if (!value || typeof value !== "object" || Array.isArray(value)) return defaults;
  return { ...defaults, ...(value as Partial<T>) };
}
