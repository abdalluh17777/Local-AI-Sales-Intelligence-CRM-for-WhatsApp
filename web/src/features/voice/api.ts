// Voice memo: POST /api/voice/memo (multipart: file, company_id, contact_id?, deal_id?) → transcript + a
// structured call note (job call_note_structure) + the suggestion to accept. The result shape is read
// tolerantly (the transcript and the note may sit at the top level or inside `output` / `result`).
// 503 voice_unavailable → the dialog shows an Arabic notice.

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { invalidateCrm } from "@/features/shared-crm/api";
import type { DecisionOut, Suggestion } from "@/features/shared-wa/types";
import { api } from "@/lib/api/client";

export interface CallNoteContact {
  name?: string | null;
  role?: string | null;
  phone?: string | null;
  email?: string | null;
}

export interface CallNote {
  outcome: string | null;
  nextAction: string | null;
  contacts: CallNoteContact[];
  summary: string | null;
}

export interface VoiceMemoResult {
  transcript: string;
  durationS: number | null;
  note: CallNote | null;
  /** The suggestion «تسجيل كنشاط» accepts (kind call_note, else the first one). */
  suggestion: Suggestion | null;
  suggestions: Suggestion[];
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function textOf(v: unknown): string | null {
  return str(v) ?? str(rec(v).text);
}

function noteOf(raw: Rec): CallNote | null {
  const interaction = rec(raw.interaction);
  const contacts = (Array.isArray(interaction.contacts) ? interaction.contacts : Array.isArray(raw.contacts) ? raw.contacts : [])
    .map((c) => rec(c))
    .map((c) => ({ name: str(c.name), role: str(c.role), phone: str(c.phone) ?? str(c.phones), email: str(c.email) ?? str(c.emails) }))
    .filter((c) => c.name || c.phone || c.email);
  const note: CallNote = {
    outcome: str(interaction.outcome) ?? str(raw.outcome),
    nextAction: str(interaction.next_action) ?? str(raw.next_action),
    contacts,
    summary: str(raw.summary),
  };
  return note.outcome || note.nextAction || note.summary || contacts.length ? note : null;
}

/**
 * The API answers with the pending `call_note` SuggestionOut itself (201): payload {transcript, summary,
 * interaction{outcome, next_action, contacts}, duration_s, attachment_id}. Older shapes ({transcript, output,
 * suggestions}) are read too.
 */
export function parseVoiceMemo(data: unknown): VoiceMemoResult {
  const raw = rec(data);
  const bare = typeof raw.id === "string" && typeof raw.kind === "string" && raw.payload && typeof raw.payload === "object";
  const d = bare ? { suggestion: raw } : raw;
  const result = rec(d.result);
  const output = rec(d.output ?? result.output);
  const suggestions = [
    ...(Array.isArray(d.suggestions) ? (d.suggestions as unknown[]) : []),
    ...(Array.isArray(result.suggestions) ? (result.suggestions as unknown[]) : []),
    ...(d.suggestion && typeof d.suggestion === "object" ? [d.suggestion] : []),
  ].filter((s): s is Suggestion => Boolean(s && typeof s === "object" && typeof (s as Rec).id === "string"));
  const suggestion = suggestions.find((s) => s.kind === "call_note") ?? suggestions.find((s) => s.kind === "summary") ?? suggestions[0] ?? null;
  const fromSuggestion = suggestion ? rec(suggestion.payload) : {};
  const note = noteOf(rec(d.note)) ?? noteOf(rec(d.structured)) ?? noteOf(output) ?? noteOf(fromSuggestion);
  const transcript = textOf(d.transcript) ?? textOf(output.transcript) ?? textOf(result.transcript) ?? textOf(fromSuggestion.transcript) ?? "";
  const duration = Number(d.duration_s ?? rec(d.transcript).duration_s ?? fromSuggestion.duration_s);
  return { transcript, durationS: Number.isFinite(duration) && duration > 0 ? duration : null, note, suggestion, suggestions };
}

export interface VoiceMemoIn {
  audio: Blob;
  filename: string;
  company_id: string;
  contact_id?: string | null;
  deal_id?: string | null;
}

export function useVoiceMemo() {
  return useMutation({
    mutationFn: async ({ audio, filename, company_id, contact_id, deal_id }: VoiceMemoIn) => {
      const form = new FormData();
      form.append("file", audio, filename); // multipart field `file` (api/app/voice/api.py)
      form.append("company_id", company_id);
      if (contact_id) form.append("contact_id", contact_id);
      if (deal_id) form.append("deal_id", deal_id);
      return parseVoiceMemo(await api.post<unknown>("/api/voice/memo", form));
    },
    meta: { silent: true },
  });
}

/** «تسجيل كنشاط»: accept the call-note suggestion (the API writes the activity), refresh the timeline. */
export function useAcceptMemo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, finalText }: { id: string; finalText?: string | null }) =>
      api.post<DecisionOut>(`/api/ai/suggestions/${encodeURIComponent(id)}/accept`, finalText ? { final_text: finalText } : {}),
    onSuccess: () => {
      invalidateCrm(qc, "activities", "tasks", "contacts", "companies", "today");
      void qc.invalidateQueries({ queryKey: ["ai", "suggestions"] });
    },
    meta: { silent: true },
  });
}

export function useRejectMemo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<DecisionOut>(`/api/ai/suggestions/${encodeURIComponent(id)}/reject`, { reason: "تجاهلها المشغل من نافذة الملاحظة الصوتية" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["ai", "suggestions"] }),
    meta: { silent: true },
  });
}

/** Fallback when the API returned no suggestion to accept: log the call directly (POST /api/activities). */
export function useLogVoiceActivity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ result, companyId, contactId, dealId }: { result: VoiceMemoResult; companyId: string; contactId?: string | null; dealId?: string | null }) =>
      api.post<unknown>("/api/activities", {
        kind: "call",
        summary: result.note?.summary ?? result.transcript.slice(0, 2000),
        company_id: companyId,
        contact_id: contactId ?? null,
        deal_id: dealId ?? null,
        payload_json: {
          outcome: result.note?.outcome ?? null,
          next_action: result.note?.nextAction ?? null,
          transcript: result.transcript,
          source: "voice_memo",
        },
      }),
    onSuccess: () => invalidateCrm(qc, "activities", "companies", "today"),
    meta: { silent: true },
  });
}
