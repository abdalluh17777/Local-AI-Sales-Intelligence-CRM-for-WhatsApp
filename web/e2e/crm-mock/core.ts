// Request context and helpers for the CRM mock handlers (e2e/crm-mock/*.ts).

import type { Request, Route } from "@playwright/test";

import type { MockApi } from "../fixtures";
import type { CrmState, Rec } from "./state";

export interface Ctx {
  route: Route;
  req: Request;
  method: string;
  path: string;
  url: URL;
  body: Rec;
  /** Raw request body (multipart uploads). */
  raw: string;
  crm: CrmState;
  api: MockApi;
  q: (key: string) => string | null;
  qa: (key: string) => string[];
  reply: (status: number, data?: unknown, contentType?: string) => Promise<true>;
  fail: (status: number, code: string, message_ar: string, detail?: unknown) => Promise<true>;
}

/** A handler answers (returns true) or declines (false/undefined) so the next one — or the base mock — runs. */
export type Handler = (ctx: Ctx) => Promise<boolean | undefined> | boolean | undefined;

/** Display text of an unknown JSON value ("" for null/undefined). */
export function str(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

export function nextId(crm: CrmState, prefix: string): string {
  crm.seq += 1;
  return `${prefix}${crm.seq}`;
}

export const nowIso = () => new Date().toISOString();

/** Sorts by `field` or `-field` (strings with localeCompare, numbers/null last). */
export function sortItems(items: Rec[], sort: string | null): Rec[] {
  if (!sort) return items;
  const desc = sort.startsWith("-");
  const key = desc ? sort.slice(1) : sort;
  const val = (r: Rec) => (key === "name" ? (r.name_normalized ?? r.name) : r[key]);
  return [...items].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    if (x === y) return 0;
    if (x === null || x === undefined) return 1;
    if (y === null || y === undefined) return -1;
    const c = typeof x === "number" && typeof y === "number" ? x - y : str(x).localeCompare(str(y), "ar");
    return desc ? -c : c;
  });
}

/** {items,total,page,page_size} from a full list and the request's page/page_size. */
export function paginate(ctx: Ctx, items: Rec[], defaultSize = 50) {
  const page = Number(ctx.q("page") ?? 1);
  const size = Number(ctx.q("page_size") ?? defaultSize);
  return { items: items.slice((page - 1) * size, page * size), total: items.length, page, page_size: size };
}

const AR_DIGITS = /[٠-٩]/g;

/** Mock Saudi normalisation: mobile → +9665…, landline → +966 1x…, 920…, e-mail, LinkedIn. */
export function normalizeChannel(
  raw: string,
  kind?: string | null,
): { kind: string; e164: string | null; normalized: string } {
  const text = raw.trim();
  if (kind === "email" || (!kind && text.includes("@")))
    return { kind: "email", e164: null, normalized: text.toLowerCase() };
  if (kind === "linkedin" || (!kind && /linkedin\.com/i.test(text)))
    return { kind: "linkedin", e164: null, normalized: text };
  let d = text.replace(AR_DIGITS, (c) => String(c.charCodeAt(0) - 0x660)).replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("966")) d = d.slice(3);
  if (d.startsWith("0")) d = d.slice(1);
  // like app/core/normalize.py: 920 numbers get an E.164 value too (+966920…), with or without +966
  if (/^920\d{6}$/.test(d)) return { kind: "unified920", e164: `+966${d}`, normalized: `+966${d}` };
  if (/^5\d{8}$/.test(d)) return { kind: kind ?? "mobile", e164: `+966${d}`, normalized: `+966${d}` };
  if (/^[1-46-7]\d{8}$/.test(d)) return { kind: kind ?? "landline", e164: `+966${d}`, normalized: `+966${d}` };
  return { kind: kind ?? "mobile", e164: null, normalized: text };
}

/** Value of a multipart field (string body). */
export function multipartField(raw: string, name: string): string | null {
  const m = new RegExp(`name="${name}"\\r?\\n\\r?\\n([^\\r\\n]*)`).exec(raw);
  return m ? (m[1] ?? null) : null;
}

export function multipartFileName(raw: string): string | null {
  const m = /filename="([^"]*)"/.exec(raw);
  return m ? (m[1] ?? null) : null;
}

export function tagsOf(crm: CrmState, entityType: string, id: string): Rec[] {
  return crm.entityTags
    .filter((e) => e.entity_type === entityType && e.entity_id === id)
    .map((e) => crm.tags.find((t) => t.id === e.tag_id))
    .filter((t): t is Rec => Boolean(t))
    .map((t) => ({ id: t.id, name: t.name, color: t.color ?? null }));
}

export function audit(
  crm: CrmState,
  action: string,
  entityType: string,
  entityId: string,
  before: Rec | null,
  after: Rec | null,
) {
  crm.audit.unshift({
    id: nextId(crm, "au"),
    actor_user_id: "1",
    actor_name: "عبدالله",
    action,
    entity_type: entityType,
    entity_id: entityId,
    before_json: before,
    after_json: after,
    at: nowIso(),
    ip: "127.0.0.1",
  });
}

/** Mirror of app/services/wa_eligibility.py (a phone of any type that a check confirmed on WhatsApp). */
export const waVerified = (ch: Rec) => ["mobile", "landline", "unified920"].includes(str(ch.kind)) && ch.wa_exists === true;
