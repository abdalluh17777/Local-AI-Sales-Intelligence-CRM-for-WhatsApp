// Request context and helpers for the WhatsApp mock handlers (e2e/wa-mock/*.ts). Same pattern as e2e/crm-mock: each
// handler answers (returns true) or declines (false/undefined) so the next one — or the base mock — runs.

import type { Request, Route } from "@playwright/test";

import type { MockApi } from "../fixtures";
import type { WaState } from "./state";

export type Rec = Record<string, unknown>;

export interface Ctx {
  route: Route;
  req: Request;
  method: string;
  path: string;
  url: URL;
  body: Rec;
  /** Raw request body (multipart uploads). */
  raw: string;
  wa: WaState;
  api: MockApi;
  q: (key: string) => string | null;
  qa: (key: string) => string[];
  reply: (status: number, data?: unknown, contentType?: string) => Promise<true>;
  fail: (status: number, code: string, message_ar: string, detail?: unknown) => Promise<true>;
  /** Regex match on the path; returns the groups (without the full match) or null. */
  match: (re: RegExp) => string[] | null;
}

export type Handler = (ctx: Ctx) => Promise<boolean | undefined> | boolean | undefined;

/** Display text of an unknown JSON value ("" for null/undefined). */
export function str(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

let seq = 1000;
/** Process-wide unique id with a prefix ("m1001"). */
export function nextId(prefix: string): string {
  seq += 1;
  return `${prefix}${seq}`;
}

/**
 * A response the test holds back until it calls `release()`: lets a test look at a pending state for as long as it
 * needs. (A fixed delay raced the assertions on a loaded machine: the state could end before it was checked.)
 */
export interface Gate {
  readonly wait: Promise<void>;
  release: () => void;
}
export function gate(): Gate {
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release: () => release() };
}

export const nowIso = () => new Date().toISOString();
/** ISO time `offsetMinutes` from now (negative = past). */
export const isoAt = (offsetMinutes: number) => new Date(Date.now() + offsetMinutes * 60_000).toISOString();

/** {items,total,page,page_size} from a full list and the request's page/page_size. */
export function paginate(ctx: Ctx, items: Rec[], defaultSize = 50) {
  const page = Number(ctx.q("page") ?? 1);
  const size = Number(ctx.q("page_size") ?? defaultSize);
  return { items: items.slice((page - 1) * size, page * size), total: items.length, page, page_size: size };
}

/** Sorts by `field` or `-field` (strings with localeCompare, numbers; null last). */
export function sortItems(items: Rec[], sort: string | null): Rec[] {
  if (!sort) return items;
  const desc = sort.startsWith("-");
  const key = desc ? sort.slice(1) : sort;
  return [...items].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    if (x === y) return 0;
    if (x === null || x === undefined) return 1;
    if (y === null || y === undefined) return -1;
    const c = typeof x === "number" && typeof y === "number" ? x - y : str(x).localeCompare(str(y), "ar");
    return desc ? -c : c;
  });
}

/** `{{ placeholders }}` and `{% … %}` tokens of a template body. */
export function placeholdersOf(body: string): string[] {
  return [...body.matchAll(/\{\{.*?\}\}|\{%.*?%\}/g)].map((m) => m[0]);
}

/** Variable names used in `{{ … }}` (company.name, contact.first_name…). */
export function variablesOf(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/\{\{\s*([a-z_]+(?:\.[a-z_]+|\[[^\]]+\])?)/g)) if (m[1]) out.add(m[1]);
  return [...out];
}

export const hasLink = (text: string) => /https?:\/\/|www\./i.test(text);

/** Mirror of app/services/wa_eligibility.py: every phone type can be on WhatsApp; a mobile is usable unless a
 * check said no, a 920 / landline number only once a check said yes. */
const PHONE_KINDS = ["mobile", "landline", "unified920"];
export const waVerified = (ch: Rec) => PHONE_KINDS.includes(str(ch.kind)) && ch.wa_exists === true;
export const waUsable = (ch: Rec) => (ch.kind === "mobile" ? ch.wa_exists !== false : waVerified(ch));
