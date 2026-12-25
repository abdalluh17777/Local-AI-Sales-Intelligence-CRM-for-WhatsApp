// Interprets /api/health components for the top-bar dots, the banner and the AI settings page.
// The component payloads are not fixed by the API contract ({[name]: {...}}), so the readers below accept the
// likely field names and fall back to "unknown" rather than guessing a healthy state.
//   model:    components.ollama | .ai | .model | .llm   {status, loaded, on_gpu, gpu_pct/vram_pct, processor, …}
//   whatsapp: components.gateway | .whatsapp            {status, accounts: [{id, label, state|status, phone, …}]}

import { isApiError } from "@/lib/api/client";
import type { Health, HealthComponent } from "@/lib/api/contract";
import { ar } from "@/lib/i18n/ar";

export type { Tone } from "@/lib/status";
import type { Tone } from "@/lib/status";

export interface ModelState {
  tone: Tone;
  label: string;
  hint?: string;
  component: HealthComponent | null;
}

export interface WhatsappAccountState {
  id: string;
  label: string;
  phone: string | null;
  tone: Tone;
  stateLabel: string;
  sendsToday: number | null;
  dailyCap: number | null;
  /** The gateway's own problem (token mismatch, failing webhook…) shown in the tooltip; null when healthy. */
  problem: string | null;
}

/** The WhatsApp gateway as a whole: `/health` component `gateway` {status, reason?, message_ar?, reachable}. */
export interface GatewayState {
  status: "ok" | "unreachable" | "error" | "degraded" | "unknown";
  tone: Tone;
  reason: string | null;
  /** Arabic explanation (the API's message_ar, else ours by reason). */
  message: string | null;
}

const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function findComponent(health: Health | undefined, names: string[]): HealthComponent | null {
  const components = health?.components;
  if (!components || typeof components !== "object") return null;
  for (const name of names) {
    const c = components[name];
    if (c && typeof c === "object") return c;
  }
  return null;
}

const DOWN = new Set(["down", "error", "unreachable", "failed", "fail", "offline", "unavailable"]);
const IDLE = new Set(["idle", "not_loaded", "unloaded", "cold", "sleeping"]);
const OK = new Set(["ok", "ready", "loaded", "up", "healthy", "running"]);

/**
 * The model dot. The API's keeper loads the model on the GPU at start-up and keeps it there (`ollama` component:
 * `loading` while the load is in flight, `loaded`, `status: error` + `load_error` when it could not load); its
 * Arabic `message_ar` becomes the tooltip hint.
 */
export function modelState(health: Health | undefined, unreachable = false): ModelState {
  if (unreachable) return { tone: "bad", label: ar.serverDown.title, component: null };
  const c = findComponent(health, ["ollama", "ai", "model", "llm"]);
  if (!c) return { tone: "neutral", label: ar.health.model.unknown, component: null };
  const status = lower(c.status);
  const message = typeof c.message_ar === "string" && c.message_ar ? c.message_ar : undefined;
  if (status === "disabled" || c.enabled === false) {
    return { tone: "neutral", label: ar.health.model.disabled, hint: message, component: c };
  }
  if (c.loading === true && c.loaded !== true && !DOWN.has(status)) {
    return { tone: "warn", label: ar.health.model.loading, hint: message ?? ar.health.model.loadingHint, component: c };
  }
  if (typeof c.load_error === "string" && c.load_error && c.loaded !== true) {
    return { tone: "bad", label: ar.health.model.loadFailed, hint: message, component: c };
  }
  if (DOWN.has(status) || c.reachable === false || c.ok === false) {
    return { tone: "bad", label: ar.health.model.down, hint: message, component: c };
  }
  const gpuPct = num(c.gpu_pct) ?? num(c.vram_pct) ?? num(c.gpu_percent);
  const processor = lower(c.processor);
  const onCpu =
    status === "cpu" ||
    c.on_cpu === true ||
    c.on_gpu === false ||
    (gpuPct !== null && gpuPct < 100) ||
    (processor.includes("cpu") && !processor.startsWith("100% gpu"));
  if (onCpu && c.loaded !== false && !IDLE.has(status)) {
    return { tone: "bad", label: ar.health.model.cpu, hint: message, component: c };
  }
  if (IDLE.has(status) || c.loaded === false) {
    return { tone: "neutral", label: ar.health.model.idle, hint: message ?? ar.health.model.idleHint, component: c };
  }
  if (OK.has(status) || c.loaded === true || c.on_gpu === true) {
    return { tone: "ok", label: ar.health.model.ready, hint: message, component: c };
  }
  return { tone: "neutral", label: ar.health.model.unknown, component: c };
}

function accountTone(state: string, enabled: unknown): { tone: Tone; label: string } {
  if (enabled === false || state === "disabled") return { tone: "neutral", label: ar.health.whatsapp.disabled };
  if (["connected", "open", "ok", "ready", "online"].includes(state)) {
    return { tone: "ok", label: ar.health.whatsapp.connected };
  }
  if (["connecting", "qr", "waiting_qr", "pairing", "starting", "reconnecting"].includes(state)) {
    return { tone: "warn", label: ar.health.whatsapp.connecting };
  }
  return { tone: "bad", label: ar.health.whatsapp.disconnected };
}

export function gatewayState(health: Health | undefined): GatewayState | null {
  const c = findComponent(health, ["gateway", "whatsapp", "wa"]);
  if (!c) return null;
  const status = lower(c.status);
  const reason = typeof c.reason === "string" && c.reason ? c.reason : null;
  const apiMessage = typeof c.message_ar === "string" && c.message_ar ? c.message_ar : null;
  const byReason = reason ? (ar.health.gateway.reasons[reason] ?? null) : null;
  if (status === "error") {
    return { status: "error", tone: "bad", reason, message: apiMessage ?? byReason ?? ar.health.gateway.error };
  }
  if (status === "degraded") {
    return { status: "degraded", tone: "warn", reason, message: apiMessage ?? byReason ?? ar.health.gateway.degraded };
  }
  if (status === "unreachable" || c.reachable === false) {
    return { status: "unreachable", tone: "bad", reason, message: apiMessage ?? ar.health.gateway.unreachable };
  }
  if (OK.has(status)) return { status: "ok", tone: "ok", reason: null, message: null };
  return { status: "unknown", tone: "neutral", reason, message: apiMessage };
}

const WORSE: Record<Tone, number> = { neutral: 0, ok: 1, info: 1, warn: 2, bad: 3 };

/**
 * One entry per account of the `gateway` component. `/health` no longer carries phone numbers (it needs no
 * session); pass `phones` (id → E.164 from /api/wa/accounts) to show them. A gateway `error` makes every dot red
 * and `degraded` at least amber, with the gateway's message in the tooltip.
 */
export function whatsappAccounts(health: Health | undefined, phones?: ReadonlyMap<string, string>): WhatsappAccountState[] {
  const c = findComponent(health, ["gateway", "whatsapp", "wa"]);
  if (!c || !Array.isArray(c.accounts)) return [];
  const gateway = gatewayState(health);
  const problemTone: Tone | null = gateway && (gateway.status === "error" || gateway.status === "degraded") ? gateway.tone : null;
  return (c.accounts as Record<string, unknown>[]).map((a, i) => {
    const state = lower(a.state ?? a.status);
    const base = accountTone(state, a.enabled);
    const id = typeof a.id === "string" || typeof a.id === "number" ? String(a.id) : `wa-${i + 1}`;
    const ownPhone = typeof a.phone === "string" ? a.phone : typeof a.number === "string" ? a.number : null;
    const tone = problemTone && WORSE[problemTone] > WORSE[base.tone] && base.tone !== "neutral" ? problemTone : base.tone;
    return {
      id,
      label: typeof a.label === "string" && a.label ? a.label : `WA-${i + 1}`,
      phone: ownPhone ?? phones?.get(id) ?? null,
      tone,
      stateLabel: base.label,
      sendsToday: num(a.sends_today),
      dailyCap: num(a.daily_cap),
      problem: problemTone ? (gateway?.message ?? null) : null,
    };
  });
}

export type BannerKind = "server" | "model" | "whatsapp";
export interface BannerState {
  kind: BannerKind;
  message: string;
  actionLabel?: string;
  actionTo?: string;
}

/**
 * At most one banner; the most severe wins: server unreachable > WhatsApp gateway refusing the CRM (token
 * mismatch) > WhatsApp disconnected > model on CPU/down. A `degraded` gateway only colours the dots amber.
 */
export function bannerState(health: Health | undefined, unreachable: boolean): BannerState | null {
  if (unreachable) return { kind: "server", message: ar.serverDown.banner };
  const gateway = gatewayState(health);
  if (gateway?.status === "error") {
    return {
      kind: "whatsapp",
      message: ar.health.bannerGateway(gateway.message ?? ar.health.gateway.error),
      actionLabel: ar.health.details,
      actionTo: "/settings/whatsapp",
    };
  }
  const down = whatsappAccounts(health).find((a) => a.tone === "bad");
  if (down) {
    return {
      kind: "whatsapp",
      message: ar.health.bannerWhatsapp(down.label),
      actionLabel: ar.health.bannerAction,
      actionTo: "/settings/whatsapp",
    };
  }
  const model = modelState(health);
  if (model.tone === "bad") {
    return {
      kind: "model",
      message: `${ar.health.bannerModel}: ${model.label}`,
      actionLabel: ar.health.bannerAiAction,
      actionTo: "/settings/ai",
    };
  }
  return null;
}

/** True when the API itself does not answer (network error or a proxy/server failure). */
export function isUnreachable(error: unknown): boolean {
  return isApiError(error) && (error.status === 0 || error.status >= 500);
}
