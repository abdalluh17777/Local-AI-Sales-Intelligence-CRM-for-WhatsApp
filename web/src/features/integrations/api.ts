// API tokens (/api/tokens) and outbound webhooks (/api/webhooks, /{id}/test). Lists may come as a bare array or a
// page; rows are normalised so the screen does not depend on optional fields.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api, isApiError, listItems } from "@/lib/api/client";

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const idOf = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "");

export const integrationKeys = {
  tokens: ["integrations", "tokens"] as const,
  webhooks: ["integrations", "webhooks"] as const,
};

export interface ApiTokenRow {
  id: string;
  name: string;
  prefix: string | null;
  scopes: string[];
  createdAt: string | null;
  createdByName: string | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
  active: boolean;
  expired: boolean;
}

export function parseToken(v: unknown): ApiTokenRow {
  const t = rec(v);
  const scopes = Array.isArray(t.scopes) ? t.scopes : Array.isArray(t.scopes_json) ? t.scopes_json : [];
  return {
    id: idOf(t.id),
    name: str(t.name) ?? "—",
    prefix: str(t.prefix) ?? str(t.token_prefix),
    scopes: scopes.filter((s): s is string => typeof s === "string"),
    createdAt: str(t.created_at),
    createdByName: str(t.created_by_name),
    lastUsedAt: str(t.last_used_at),
    expiresAt: str(t.expires_at),
    active: t.is_active !== false && !t.revoked_at,
    expired: t.expired === true || (typeof t.expires_at === "string" && Date.parse(t.expires_at) < Date.now()),
  };
}

/** null = the endpoint does not exist (older API); 403 is an error the screen explains. */
async function listOrNull<T>(path: string, parse: (v: unknown) => T, signal: AbortSignal): Promise<T[] | null> {
  try {
    const data = await api.get<unknown>(path, { signal });
    return listItems(data as { items?: unknown[] } | unknown[]).map(parse);
  } catch (err) {
    if (isApiError(err) && (err.status === 404 || err.status === 405)) return null;
    throw err;
  }
}

export function useApiTokens() {
  return useQuery({
    queryKey: integrationKeys.tokens,
    queryFn: ({ signal }) => listOrNull("/api/tokens", parseToken, signal),
    retry: false,
    meta: { silent: true },
  });
}

export interface TokenCreateIn {
  name: string;
  /** intake (default) = the website form only (POST /api/intake/lead, GET /api/health); read = GET only;
   *  write = changes data and needs confirm_write. */
  scopes: ("intake" | "read" | "write")[];
  expires_at?: string | null;
  confirm_write?: boolean;
}

/** POST /api/tokens → TokenOut with the plain `token` (the only time it is returned). */
export function useCreateToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: TokenCreateIn) => {
      const data = rec(await api.post<unknown>("/api/tokens", body));
      const token = str(data.token) ?? str(data.plain_token) ?? "";
      return { row: parseToken(data), token };
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: integrationKeys.tokens }),
    meta: { silent: true },
  });
}

/** DELETE /api/tokens/{id}: the token stops working at once and disappears from the list. */
export function useRevokeToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<unknown>(`/api/tokens/${encodeURIComponent(id)}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: integrationKeys.tokens }),
  });
}

export interface WebhookRow {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  lastStatus: string | null;
  lastDeliveredAt: string | null;
  failures: number;
  /** Deliveries waiting / given up (WebhookOut.pending / failed). */
  pending: number;
  failed: number;
  /** «abcd…»: the first characters of the signing secret. */
  secretHint: string | null;
  /** The URL points at this machine or the local network (WebhookOut.is_local): shown with a warning chip. */
  isLocal: boolean;
  /** The admin allowed a link-local / metadata address (WebhookOut.allow_private). */
  allowPrivate: boolean;
}

export function parseWebhook(v: unknown): WebhookRow {
  const w = rec(v);
  const events = Array.isArray(w.events) ? w.events : Array.isArray(w.events_json) ? w.events_json : [];
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    id: idOf(w.id),
    url: str(w.url) ?? "",
    events: events.filter((e): e is string => typeof e === "string"),
    active: w.is_active !== false,
    lastStatus: str(w.last_status) ?? (typeof w.last_status === "number" ? String(w.last_status) : null),
    lastDeliveredAt: str(w.last_delivered_at) ?? str(w.last_delivery_at),
    failures: n(w.failures),
    pending: n(w.pending),
    failed: n(w.failed),
    secretHint: str(w.secret_hint),
    isLocal: w.is_local === true,
    allowPrivate: w.allow_private === true,
  };
}

/** A link-local / cloud-metadata address (169.254.x.x, fd00::/8, fe80::/10): refused unless allow_private. */
export function looksMetadata(url: string): boolean {
  try {
    const host = new URL(url.trim()).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return /^(169\.254\.|fd[0-9a-f]{2}:|fe[89ab][0-9a-f]:)/.test(host);
  } catch {
    return false;
  }
}

/** Client-side hint before saving: a loopback / private / single-label host (the API decides and stores
 *  `is_local`; this only shows the warning early). */
export function looksLocal(url: string): boolean {
  let host: string;
  try {
    host = new URL(url.trim()).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "::1") return true;
  if (!host.includes(".") && !host.includes(":")) return true;
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][0-9a-f]{2}:|fe80:)/.test(host);
}

export function useWebhooks() {
  return useQuery({
    queryKey: integrationKeys.webhooks,
    queryFn: ({ signal }) => listOrNull("/api/webhooks", parseWebhook, signal),
    retry: false,
    meta: { silent: true },
  });
}

export interface WebhookEvent {
  event: string;
  /** Arabic label from the API (label_ar), else ours. */
  label: string | null;
}

/** Events a webhook can subscribe to: GET /api/webhooks/events → [{event, label_ar}], else the known set. */
export const DEFAULT_EVENTS: WebhookEvent[] = ["inbox.reply", "deal.won", "contact.created", "inbox.opt_out"].map((event) => ({ event, label: null }));

export function useWebhookEvents() {
  return useQuery({
    queryKey: ["integrations", "webhook-events"] as const,
    queryFn: async ({ signal }): Promise<WebhookEvent[]> => {
      try {
        const data = await api.get<unknown>("/api/webhooks/events", { signal });
        const list = Array.isArray(data) ? data : Array.isArray(rec(data).events) ? (rec(data).events as unknown[]) : [];
        const events = list
          .map((e): WebhookEvent | null => {
            if (typeof e === "string") return { event: e, label: null };
            const name = str(rec(e).event) ?? str(rec(e).name);
            return name ? { event: name, label: str(rec(e).label_ar) } : null;
          })
          .filter((e): e is WebhookEvent => e !== null);
        return events.length ? events : DEFAULT_EVENTS;
      } catch {
        return DEFAULT_EVENTS;
      }
    },
    staleTime: Infinity,
    retry: false,
    meta: { silent: true },
  });
}

export interface WebhookIn {
  url: string;
  events: string[];
  is_active: boolean;
  /** PATCH only: a new signing secret, returned once in the answer. */
  rotate_secret?: boolean;
  /** Allow a link-local / cloud-metadata address (refused otherwise). */
  allow_private?: boolean;
}

/** POST (the answer carries the generated `secret`, shown once) or PATCH; resolves with the secret if any. */
export function useSaveWebhook() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }: { id?: string; body: WebhookIn }) => {
      const data = rec(id ? await api.patch<unknown>(`/api/webhooks/${encodeURIComponent(id)}`, body) : await api.post<unknown>("/api/webhooks", body));
      return { row: parseWebhook(data), secret: str(data.secret) };
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: integrationKeys.webhooks }),
    meta: { silent: true },
  });
}

export function useDeleteWebhook() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<unknown>(`/api/webhooks/${encodeURIComponent(id)}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: integrationKeys.webhooks }),
  });
}

export interface WebhookTestResult {
  ok: boolean;
  status: string;
  error: string | null;
}

export function useTestWebhook() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string): Promise<WebhookTestResult> => {
      const d = rec(await api.post<unknown>(`/api/webhooks/${encodeURIComponent(id)}/test`));
      const code = d.status_code ?? d.response_code ?? d.status;
      const ok = d.ok === true || d.delivered === true || (typeof code === "number" && code >= 200 && code < 300);
      return { ok, status: typeof code === "number" || typeof code === "string" ? String(code) : ok ? "OK" : "—", error: str(d.error) ?? str(d.last_error) ?? str(d.message_ar) };
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: integrationKeys.webhooks }),
    meta: { silent: true },
  });
}
