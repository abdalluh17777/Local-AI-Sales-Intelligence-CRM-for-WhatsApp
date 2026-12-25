// Live-event helpers for the screens (events published by the API: wa.connection, inbox.message, inbox.status,
// inbox.reaction, inbox.conversation, campaign.progress, ai.suggestion, ai.suggestion.decided, contact.opted_out).

import { useQueryClient } from "@tanstack/react-query";

import { useLiveEvents } from "@/lib/live/hooks";

/** Invalidate the queries under `roots` whenever one of the live event `types` arrives. */
export function useLiveInvalidate(types: readonly string[], roots: readonly (readonly unknown[])[]) {
  const qc = useQueryClient();
  useLiveEvents("*", (_payload, event) => {
    if (!types.includes(event.type)) return;
    for (const key of roots) void qc.invalidateQueries({ queryKey: key });
  });
}

/** Payload of `campaign.progress`. */
export interface CampaignProgress {
  campaign_id: string;
  status: string;
  counts: Record<string, number>;
}

/** Payload of `wa.connection`. */
export interface WaConnectionEvent {
  account_id: string;
  label?: string;
  status: string;
  previous?: string;
  phone?: string | null;
  reason?: string | null;
  reason_ar?: string | null;
  qr?: string | null;
  qr_expires_at?: string | null;
  pairing_code?: string | null;
}

/** Payload of `inbox.message`. */
export interface InboxMessageEvent {
  conversation_id: string;
  message_id: string;
  direction: string;
  state?: string;
  status?: string;
  unread_count?: number;
  company_id?: string | null;
  contact_id?: string | null;
  is_unknown?: boolean;
  opted_out?: boolean;
  /** The reply looks like an opt-out but is not certain: sends are held and the conversation needs attention. */
  suspected_opt_out?: boolean;
  needs_attention?: boolean;
  campaign_id?: string | null;
}

/** Payload of `inbox.status`. */
export interface InboxStatusEvent {
  conversation_id: string;
  message_id: string;
  wa_message_id?: string | null;
  status: string;
  campaign_id?: string | null;
}

/** Payload of `ai.suggestion`. */
export interface AiSuggestionEvent {
  conversation_id: string;
  company_id?: string | null;
  contact_id?: string | null;
  job_id?: string;
  intent?: string;
  needs_attention?: boolean;
  suggestion_ids?: string[];
}
