// Hand-written API shapes (the backend implements exactly this contract). When the API publishes
// api/openapi.json, `npm run gen:api` regenerates ./types.gen.ts; later packages should move to those generated
// types and shrink this file. Errors are always {error: {code, message_ar, detail}} (see client.ts).

export type Iso = string; // ISO 8601 timestamp (UTC from the server)
/** Record ids are opaque strings in the API (not numbers). */
export type Id = string;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

// --- health ---------------------------------------------------------------------------------------------------
export interface HealthComponent {
  status?: string;
  [key: string]: unknown;
}
export interface Health {
  status: string; // "ok" when every component is healthy
  version: string;
  time: Iso;
  db: unknown;
  components: Record<string, HealthComponent>;
}

// --- auth and users -------------------------------------------------------------------------------------------
export type Role = "admin" | "operator";

export interface User {
  id: Id;
  name: string;
  email: string;
  role: Role;
  is_active: boolean;
  last_login_at: Iso | null;
  created_at: Iso;
}

export interface AuthStatus {
  needs_bootstrap: boolean;
}
export interface BootstrapRequest {
  name: string;
  email: string;
  password: string;
}
export interface LoginRequest {
  email: string;
  password: string;
}
export interface UserResponse {
  user: User;
}
export interface MeResponse {
  user: User;
  active_shift: Shift | null;
}
export interface CreateUserRequest {
  name: string;
  email: string;
  password: string;
  role: Role;
}
export interface UpdateUserRequest {
  name?: string;
  role?: Role;
  is_active?: boolean;
  password?: string;
}

// --- shifts ---------------------------------------------------------------------------------------------------
export interface Shift {
  id: Id;
  user_id: Id;
  user_name: string;
  started_at: Iso;
  ended_at: Iso | null;
  handover_note: string | null;
  ai_summary_json: unknown;
}
export interface CurrentShiftResponse {
  shift: Shift | null;
}
export interface EndShiftRequest {
  handover_note: string;
}

// --- settings -------------------------------------------------------------------------------------------------
export interface BusinessHours {
  /** 0 = Sunday … 6 = Saturday */
  days: number[];
  start: string; // "HH:MM"
  end: string; // "HH:MM"
  timezone: string;
}
export interface WarmupStage {
  days: number;
  cap: number;
}
export interface SendingPolicy {
  warmup: WarmupStage[];
  steady_cap: number;
  min_gap_seconds: number;
  jitter_pct: number;
  typing_min_s: number;
  typing_max_s: number;
  no_links_first: boolean;
  dedupe_days: number;
  followup_after_read_days: number;
  followup_after_send_days: number;
  consecutive_failures_pause: number;
  kill_switch: boolean;
}
export interface AiSettings {
  model: string;
  temperature_drafts: number;
  temperature_structured: number;
  think_on_triage: boolean;
  enabled: boolean;
  /** Load the model on the GPU at start-up and keep it loaded while the CRM runs (default true). */
  keep_loaded: boolean;
}
export interface BackupSettings {
  nightly_at: string;
  keep: number;
  mirror_path: string;
  /** Copy gateway\auth (the WhatsApp session keys) to the mirror folder too (default false: local zips only). */
  mirror_include_auth?: boolean;
}
export interface BrandSettings {
  company: string;
  sender_name: string;
  signature: string;
}

export interface SettingsMap {
  business_hours: BusinessHours;
  sending_policy: SendingPolicy;
  opt_out_keywords: string[];
  /** Explicit phrases («أوقفوا الرسائل»): an automatic opt-out wherever they appear. */
  opt_out_phrases: string[];
  ai: AiSettings;
  backup: BackupSettings;
  lan_enabled: boolean;
  brand: BrandSettings;
}
export type SettingKey = keyof SettingsMap;
/** GET /api/settings: every key may be missing on a fresh database; unknown keys are kept as-is. */
export type Settings = Partial<SettingsMap> & Record<string, unknown>;

// --- notifications --------------------------------------------------------------------------------------------
export interface Notification {
  id: Id;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  read_at: Iso | null;
  created_at: Iso;
}
/** GET /api/notifications?unread=1 → a page; unread_count is the bell number. */
export interface NotificationList {
  items: Notification[];
  total: number;
  page?: number;
  page_size?: number;
  unread_count?: number;
}

// --- search ---------------------------------------------------------------------------------------------------
export type AuditClass = "A1" | "A2" | "B" | "C" | "E" | "X";
export interface CompanyHit {
  id: Id;
  name: string;
  city: string | null;
  audit_class: string | null; // AuditClass, kept open for future classes
  is_archived?: boolean;
}
export interface ContactHit {
  id: Id;
  full_name: string;
  company_id: Id | null;
  company_name: string | null;
  role: string | null;
}
export interface MessageHit {
  id: Id;
  conversation_id: Id;
  snippet: string;
  occurred_at: Iso;
}
export interface SearchResults {
  companies: CompanyHit[];
  contacts: ContactHit[];
  messages: MessageHit[];
}

// --- live events (WS /api/ws) ---------------------------------------------------------------------------------
export interface LiveEvent<T = unknown> {
  type: string;
  payload: T;
  at: Iso;
}
