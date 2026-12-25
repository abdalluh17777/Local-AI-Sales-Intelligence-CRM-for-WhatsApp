// Non-component helpers of the memory screen: kind order, re-verification, a tiny safe Markdown parser (no HTML is
// ever injected: the parser produces plain blocks that components render as React elements), bundle manifest fields.

import type { MemoryDoc } from "@/features/shared-wa/types";

/** Display order of the kinds (DESIGN.md 4.11). */
export const KIND_ORDER = ["product", "faq", "objection", "playbook", "style", "company_note"] as const;

/** Bundle preview jobs (GET /api/memory/bundle?job=). */
export const BUNDLE_JOBS = [
  "reply_triage",
  "objection_answer",
  "opening_drafts",
  "proofread",
  "template_variants",
  "hook_sentence",
  "thread_summary",
] as const;

export const REVERIFY_DAYS = 30;
const DAY_MS = 86_400_000;

/** Today in Asia/Riyadh as YYYY-MM-DD (the value of a date input). */
export function riyadhToday(now: number = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(now),
  );
}

/** True when `verified_on` (YYYY-MM-DD) is more than 30 days before `now`. */
export function needsReverify(verifiedOn: string | null | undefined, now: number): boolean {
  if (!verifiedOn) return false;
  const t = Date.parse(`${verifiedOn.slice(0, 10)}T00:00:00+03:00`);
  if (Number.isNaN(t)) return false;
  return now - t > REVERIFY_DAYS * DAY_MS;
}

export interface KindGroup {
  kind: string;
  docs: MemoryDoc[];
}

/** Documents grouped by kind in KIND_ORDER (unknown kinds last), titles sorted inside a group. */
export function groupByKind(docs: MemoryDoc[]): KindGroup[] {
  const map = new Map<string, MemoryDoc[]>();
  for (const d of docs) {
    const list = map.get(d.kind) ?? [];
    list.push(d);
    map.set(d.kind, list);
  }
  const known: string[] = [...KIND_ORDER];
  const kinds = [...known.filter((k) => map.has(k)), ...[...map.keys()].filter((k) => !known.includes(k)).sort()];
  return kinds.map((kind) => ({
    kind,
    docs: (map.get(kind) ?? []).slice().sort((a, b) => (a.priority ?? 3) - (b.priority ?? 3) || a.title.localeCompare(b.title, "ar")),
  }));
}

// --- Markdown ---------------------------------------------------------------------------------------------------

export type Inline = { text: string; bold?: boolean; code?: boolean };
export type MdBlock =
  | { type: "heading"; level: number; content: Inline[] }
  | { type: "paragraph"; content: Inline[] }
  | { type: "list"; ordered: boolean; items: Inline[][] }
  | { type: "quote"; content: Inline[] }
  | { type: "rule" };

/** **bold** and `code` spans; everything else is plain text. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const re = /\*\*([^*]+)\*\*|__([^_]+)__|`([^`]+)`/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    if (m[3] !== undefined) out.push({ text: m[3], code: true });
    else out.push({ text: m[1] ?? m[2] ?? "", bold: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

const UL = /^\s*[-*•+]\s+(.*)$/;
const OL = /^\s*[0-9٠-٩]+[.)]\s+(.*)$/;

/** Headings (#…######), bullet and numbered lists, block quotes, rules and paragraphs. HTML comments are dropped. */
export function parseMarkdown(src: string): MdBlock[] {
  const text = src.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
  const lines = text.split("\n");
  const blocks: MdBlock[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: Inline[][] } | null = null;

  const flushPara = () => {
    if (para.length) blocks.push({ type: "paragraph", content: parseInline(para.join(" ").trim()) });
    para = [];
  };
  const flushList = () => {
    if (list) blocks.push({ type: "list", ordered: list.ordered, items: list.items });
    list = null;
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (heading) {
      flushPara();
      flushList();
      blocks.push({ type: "heading", level: heading[1]?.length ?? 1, content: parseInline(heading[2] ?? "") });
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushPara();
      flushList();
      blocks.push({ type: "rule" });
      continue;
    }
    const ul = UL.exec(line);
    const ol = ul ? null : OL.exec(line);
    if (ul || ol) {
      flushPara();
      const ordered = Boolean(ol);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push(parseInline(((ul ?? ol)?.[1] ?? "").trim()));
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flushPara();
      flushList();
      blocks.push({ type: "quote", content: parseInline(quote[1] ?? "") });
      continue;
    }
    flushList();
    para.push(line.trim());
  }
  flushPara();
  flushList();
  return blocks;
}

// --- bundle manifest --------------------------------------------------------------------------------------------

export interface ManifestRow {
  group: string;
  title: string;
  kind: string;
  key: string;
  priority: number | null;
  tokens: number | null;
  reason: string;
  protected: boolean;
}

const s = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Known fields of a manifest/dropped entry (unknown ones are ignored). */
export function manifestRow(entry: Record<string, unknown>): ManifestRow {
  const title = s(entry.title);
  const section = s(entry.section);
  const matched = Array.isArray(entry.matched) ? entry.matched.filter((x): x is string => typeof x === "string") : [];
  const reason = s(entry.reason) || (matched.length ? matched.join("، ") : "") || s(entry.role);
  return {
    group: s(entry.group),
    title: title && section ? `${title} › ${section}` : title || section,
    kind: s(entry.kind),
    key: s(entry.key),
    priority: n(entry.priority),
    tokens: n(entry.tokens),
    reason,
    protected: entry.protected === true,
  };
}

/** A cited fact from objection_answer: `{text, supported}` or a bare string (treated as unchecked). */
export interface CitedFact {
  text: string;
  supported: boolean | null;
}

export function citedFacts(raw: unknown): CitedFact[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((f): CitedFact | null => {
      if (typeof f === "string") return { text: f, supported: null };
      if (f && typeof f === "object") {
        const o = f as Record<string, unknown>;
        const text = s(o.text) || s(o.fact);
        if (!text) return null;
        return { text, supported: typeof o.supported === "boolean" ? o.supported : null };
      }
      return null;
    })
    .filter((f): f is CitedFact => f !== null);
}
