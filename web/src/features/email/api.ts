// E-mail (api/app/email/api.py): SMTP settings (GET/PUT /api/email/settings, admin; the password comes back
// masked as «********»), POST /api/email/test (to the signed-in admin's own address), AI draft (POST
// /api/email/draft → AiResultOut: output {subject, body_text, …} + one `email` suggestion), send (POST
// /api/email/send; 503 email_not_configured → mailto: fallback from GET /api/email/mailto).

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { invalidateCrm } from "@/features/shared-crm/api";
import { api, isApiError } from "@/lib/api/client";

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export const emailKeys = { settings: ["email", "settings"] as const };

/** The API's mask for a stored password: sending it back (or null) keeps the password. */
export const PASSWORD_MASK = "********";

export interface EmailSettings {
  configured: boolean;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  fromName: string;
  fromEmail: string;
  /** Port 465 = implicit TLS, any other port = STARTTLS (when true). */
  useTls: boolean;
}

export function parseEmailSettings(data: unknown): EmailSettings {
  const d = rec(data);
  const port = Number(d.port);
  return {
    configured: d.configured === true,
    host: str(d.host),
    port: Number.isFinite(port) && port > 0 ? port : 587,
    username: str(d.username),
    hasPassword: d.has_password === true || str(d.password) === PASSWORD_MASK,
    fromName: str(d.from_name),
    fromEmail: str(d.from_email) || str(d.from_address),
    useTls: d.use_tls !== false,
  };
}

/** GET /api/email/settings; null when the endpoint does not exist (older API). */
export function useEmailSettings(enabled = true) {
  return useQuery({
    queryKey: emailKeys.settings,
    queryFn: async ({ signal }) => {
      try {
        return parseEmailSettings(await api.get<unknown>("/api/email/settings", { signal }));
      } catch (err) {
        if (isApiError(err) && (err.status === 404 || err.status === 405)) return null;
        throw err;
      }
    },
    enabled,
    retry: false,
    meta: { silent: true },
  });
}

export interface EmailSettingsIn {
  host: string;
  port: number;
  username: string;
  /** Empty = keep the stored password (sent as null). */
  password: string;
  from_name: string;
  from_email: string;
  use_tls: boolean;
}

export function useSaveEmailSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (values: EmailSettingsIn) =>
      api.put<unknown>("/api/email/settings", {
        host: values.host.trim(),
        port: values.port,
        username: values.username.trim() || null,
        password: values.password ? values.password : null,
        from_name: values.from_name.trim() || null,
        from_email: values.from_email.trim(),
        use_tls: values.use_tls,
      }),
    onSuccess: (data) => {
      if (data && typeof data === "object") qc.setQueryData(emailKeys.settings, parseEmailSettings(data));
      else void qc.invalidateQueries({ queryKey: emailKeys.settings });
    },
    meta: { silent: true },
  });
}

/** POST /api/email/test → {sent, to}: a test message to the signed-in admin's own address. */
export function useTestEmail() {
  return useMutation({
    mutationFn: async () => {
      const d = rec(await api.post<unknown>("/api/email/test"));
      return { sent: d.sent === true, to: str(d.to) };
    },
    meta: { silent: true },
  });
}

/** Purposes of the `email_draft` job. */
export const EMAIL_PURPOSES = ["opening", "followup", "quote", "custom"] as const;
export type EmailPurpose = (typeof EMAIL_PURPOSES)[number];

export interface EmailDraftIn {
  company_id: string;
  contact_id?: string | null;
  purpose: EmailPurpose;
  instructions?: string | null;
}

export interface EmailDraft {
  subject: string;
  body: string;
  suggestionId: string | null;
  /** The draft's flags (offer policy: hard → not offered, soft → edit before sending). */
  flags: string[];
}

export function parseDraft(data: unknown): EmailDraft {
  const d = rec(data);
  const out = rec(d.output ?? rec(d.result).output ?? d.draft ?? d);
  const suggestions = Array.isArray(d.suggestions) ? (d.suggestions as unknown[]) : [];
  const suggestion = rec(suggestions.find((s) => rec(s).kind === "email") ?? suggestions[0] ?? d.suggestion);
  const payload = rec(suggestion.payload);
  const flags = Array.isArray(out.flags) ? out.flags : Array.isArray(payload.flags) ? payload.flags : [];
  return {
    subject: str(out.subject) || str(payload.subject),
    body: str(out.body_text) || str(out.body) || str(payload.body_text) || str(payload.body) || str(payload.text),
    suggestionId: typeof suggestion.id === "string" ? suggestion.id : null,
    flags: flags.filter((f): f is string => typeof f === "string"),
  };
}

export function useEmailDraft() {
  return useMutation({
    mutationFn: async (body: EmailDraftIn) => parseDraft(await api.post<unknown>("/api/email/draft", body)),
    meta: { silent: true },
  });
}

export interface EmailSendIn {
  to_email: string;
  contact_id?: string | null;
  company_id?: string | null;
  subject: string;
  body_text: string;
  attachment_ids: string[];
  suggestion_id?: string | null;
}

/** At most 10 attachments per message (EmailSendIn.attachment_ids). */
export const MAX_ATTACHMENTS = 10;

export function useSendEmail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: EmailSendIn) => api.post<unknown>("/api/email/send", body),
    onSuccess: () => {
      invalidateCrm(qc, "activities", "companies", "contacts");
      void qc.invalidateQueries({ queryKey: ["ai", "suggestions"] });
    },
    meta: { silent: true },
  });
}

/** True when sending failed because no SMTP server is configured (the dialog then offers mailto:). */
export function isNotConfigured(err: unknown): boolean {
  return isApiError(err) && (err.code === "email_not_configured" || (err.status === 503 && err.code !== "network_error"));
}

function localMailto(to: string, subject: string, body: string): string {
  const q = new URLSearchParams();
  if (subject) q.set("subject", subject);
  if (body) q.set("body", body);
  return `mailto:${encodeURIComponent(to)}?${q.toString().replace(/\+/g, "%20")}`;
}

/** GET /api/email/mailto?to&subject&body → {url, to}; falls back to a local mailto: link. */
export async function fetchMailto(to: string, subject: string, body: string): Promise<string> {
  try {
    const data = await api.get<unknown>("/api/email/mailto", { query: { to, subject, body } });
    const url = str(rec(data).url);
    if (url.startsWith("mailto:")) return url;
  } catch {
    /* older API: build it here */
  }
  return localMailto(to, subject, body);
}
