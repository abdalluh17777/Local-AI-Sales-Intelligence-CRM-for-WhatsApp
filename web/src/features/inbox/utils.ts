// Non-component helpers for the inbox.

import type { Conversation, Message, Suggestion } from "@/features/shared-wa/types";
import { ti } from "@/features/inbox/i18n";
import { formatDate, LOCALE, TIME_ZONE } from "@/lib/format";

// The thread never gets narrower than this next to the list and the details panel.
export const THREAD_MIN_WIDTH = 420;

/**
 * Inbox panes for the room the inbox really has (its own width, not the viewport: the app sidebar takes 248 px, or
 * 64 px folded). `split` = list and thread side by side; `wide` = the details panel beside them too (else it opens
 * in a drawer); below `split` one pane shows at a time. `list` / `side` are the column widths in px.
 */
export function inboxPanes(width: number): { list: number; side: number; split: boolean; wide: boolean } {
  const list = width >= 1200 ? 320 : 288;
  const side = width >= 1260 ? 360 : 320;
  return { list, side, split: width >= list + THREAD_MIN_WIDTH, wide: width >= list + THREAD_MIN_WIDTH + side };
}

/** Title of a conversation: company, else contact, else the WhatsApp push name, else the phone. */
export function conversationTitle(c: Pick<Conversation, "company_name" | "contact_name" | "push_name" | "phone" | "wa_jid" | "is_unknown" | "ai_summary">): string {
  return c.company_name || c.contact_name || c.push_name || (c.is_unknown ? c.ai_summary : null) || c.phone || c.wa_jid;
}

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** Riyadh calendar day "YYYY-MM-DD" of an instant. */
export function riyadhDay(value: string | number | Date): string {
  return dayFmt.format(new Date(value));
}

/** Day separator label: اليوم / أمس / the date. */
export function dayLabel(day: string, now = Date.now()): string {
  const today = riyadhDay(now);
  const yesterday = riyadhDay(now - 86_400_000);
  if (day === today) return ti.today;
  if (day === yesterday) return ti.yesterday;
  return formatDate(`${day}T12:00:00+03:00`);
}

const shortTime = new Intl.DateTimeFormat(LOCALE, { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const shortDate = new Intl.DateTimeFormat(LOCALE, { timeZone: TIME_ZONE, calendar: "gregory", day: "numeric", month: "short" });

/** List time: hh:mm today, أمس, else "3 أكتوبر". */
export function listTime(value: string | null | undefined, now = Date.now()): string {
  if (!value) return "";
  const d = new Date(value);
  const day = riyadhDay(d);
  if (day === riyadhDay(now)) return shortTime.format(d);
  if (day === riyadhDay(now - 86_400_000)) return ti.yesterday;
  return shortDate.format(d);
}

/** A download/view URL for message media when the API provides one (`media_url`; not in the schema yet). */
export function mediaUrl(m: Message): string | null {
  const url = (m as Message & { media_url?: unknown }).media_url;
  return typeof url === "string" && url ? url : null;
}

/** File name from a media path (Windows or POSIX separators). */
export function fileName(path: string | null | undefined): string | null {
  if (!path) return null;
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || null;
}

export function mediaKind(m: Message): string | null {
  if (m.media_kind) return m.media_kind;
  const mime = m.media_mime ?? "";
  if (!mime && !m.media_path) return null;
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "document";
}

export const isOutbound = (m: Pick<Message, "direction">) => m.direction === "outbound" || m.direction === "out";

/** Typed views of suggestion payloads (reply_triage). */
export interface ReplyPayload {
  label?: string;
  text?: string;
  intent?: string;
  flags?: string[];
  interest_score?: number;
}
export interface NewContact {
  name?: string | null;
  role?: string | null;
  phone?: string | null;
  email?: string | null;
  phones_e164?: string[];
}
export interface UpdatePayload {
  intent?: string;
  summary?: string;
  interest_score?: number;
  lifecycle_stage?: string | null;
  deal_stage_hint?: string | null;
  next_followup_days?: number | null;
  tasks?: { title: string; due_in_days?: number }[];
  new_contact?: NewContact | null;
  opt_out?: boolean;
}
export interface ContactPayload {
  new_contact?: NewContact;
  existing?: { contact_id?: string; full_name?: string; company_name?: string | null }[];
  confidence?: number;
}

export function payloadOf<T>(s: Suggestion): T {
  return (s.payload ?? {}) as T;
}

const created = (s: Suggestion) => Date.parse(s.created_at ?? "") || 0;

/**
 * Pending suggestions to show for a conversation (the API lists newest first and older triages stay pending):
 * the replies of the newest triage job in the order the model wrote them (max 3), the newest record update, and
 * every contact card (newest first).
 */
export function currentSuggestions(items: Suggestion[]) {
  const newestFirst = [...items].sort((a, b) => created(b) - created(a));
  const replyAll = newestFirst.filter((s) => s.kind === "reply");
  const job = replyAll[0]?.job_id;
  const replies = (job ? replyAll.filter((s) => s.job_id === job) : replyAll)
    .slice(0, 3)
    .sort((a, b) => created(a) - created(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const update = newestFirst.find((s) => s.kind === "update") ?? null;
  const contacts = newestFirst.filter((s) => s.kind === "contact");
  return { replies, update, contacts };
}

/** `raw_json` of a message when the API sends it (not in every schema version). */
function rawOf(m: Message): Record<string, unknown> {
  const raw = (m as Message & { raw_json?: unknown }).raw_json;
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

/** Transcript of a voice message: `raw_json.transcript` (string or {text}), or a top-level `transcript`. */
export function transcriptOf(m: Message): string | null {
  const own = (m as Message & { transcript?: unknown }).transcript;
  const raw = rawOf(m).transcript ?? own;
  if (typeof raw === "string") return raw.trim() || null;
  if (raw && typeof raw === "object" && typeof (raw as { text?: unknown }).text === "string") {
    return (raw as { text: string }).text.trim() || null;
  }
  return null;
}

/**
 * A message being sent right now: the dispatcher's `queued` placeholder (`raw_json.placeholder`, no WhatsApp id
 * yet) or the composer's optimistic bubble. A queued message with `unknown_delivery` is not one (its fate is open).
 */
export function isSendingPlaceholder(m: Message): boolean {
  if (m.status === "sending") return true;
  if (m.status !== "queued" || m.unknown_delivery) return false;
  return rawOf(m).placeholder === true || !m.wa_message_id;
}
