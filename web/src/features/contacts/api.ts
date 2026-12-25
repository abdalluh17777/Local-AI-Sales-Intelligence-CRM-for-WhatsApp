import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { invalidateCrm } from "@/features/shared-crm/api";
import type {
  AiResult,
  Channel,
  ChannelCreate,
  ChannelPatch,
  CheckOut,
  CheckResult,
  Contact,
  ContactCreate,
  ContactPatch,
  Page,
} from "@/features/shared-crm/types";
import { api } from "@/lib/api/client";

export interface ContactFilter {
  q?: string;
  company_id?: string;
  is_decision_maker?: boolean;
  consent_status?: string[];
  has_whatsapp?: boolean;
  page?: number;
  page_size?: number;
  sort?: string;
}

export const contactKeys = {
  all: ["contacts"] as const,
  list: (f: ContactFilter) => ["contacts", "list", f] as const,
  detail: (id: string) => ["contacts", "detail", id] as const,
};

const enc = encodeURIComponent;

export function useContacts(filter: ContactFilter, enabled = true) {
  return useQuery({
    queryKey: contactKeys.list(filter),
    queryFn: ({ signal }) => api.get<Page<Contact>>("/api/contacts", { query: { ...filter }, signal }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useContact(id: string | null | undefined) {
  return useQuery({
    queryKey: contactKeys.detail(id ?? ""),
    queryFn: ({ signal }) => api.get<Contact>(`/api/contacts/${enc(id ?? "")}`, { signal }),
    enabled: Boolean(id),
  });
}

function useContactWrite<TVars, TOut>(fn: (v: TVars) => Promise<TOut>, silent = false) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    meta: { silent },
    onSuccess: () => invalidateCrm(qc, "contacts", "companies", "today"),
  });
}

export const useCreateContact = () =>
  useContactWrite((body: ContactCreate) => api.post<Contact>("/api/contacts", body), true);

export const useUpdateContact = () =>
  useContactWrite(({ id, ...body }: ContactPatch & { id: string }) =>
    api.patch<Contact>(`/api/contacts/${enc(id)}`, body),
  );

export const useDeleteContact = () => useContactWrite((id: string) => api.delete<void>(`/api/contacts/${enc(id)}`));

/** POST /api/contacts/{id}/channels → the whole contact (the new channel carries the normalised value). */
export const useAddChannel = () =>
  useContactWrite(
    ({ contactId, ...body }: ChannelCreate & { contactId: string }) =>
      api.post<Contact>(`/api/contacts/${enc(contactId)}/channels`, body),
    true,
  );

export const useUpdateChannel = () =>
  useContactWrite(({ contactId, channelId, ...body }: ChannelPatch & { contactId: string; channelId: string }) =>
    api.patch<Channel>(`/api/contacts/${enc(contactId)}/channels/${enc(channelId)}`, body),
  );

export const useDeleteChannel = () =>
  useContactWrite(({ contactId, channelId }: { contactId: string; channelId: string }) =>
    api.delete<void>(`/api/contacts/${enc(contactId)}/channels/${enc(channelId)}`),
  );

export const useOptOut = () =>
  useContactWrite(({ id, reason }: { id: string; reason?: string | null }) =>
    api.post<Contact>(`/api/contacts/${enc(id)}/opt-out`, { reason: reason || null }),
  );

/** WhatsApp check of one channel; the caller shows "البوابة غير متاحة" on 404/503. */
export const useVerifyChannel = () =>
  useContactWrite(
    ({ contactId, channelId }: { contactId: string; channelId: string }) =>
      api.post<CheckResult>(`/api/contacts/${enc(contactId)}/channels/${enc(channelId)}/verify`),
    true,
  );

/** Bulk WhatsApp check (POST /api/wa/check). */
export const useBulkVerify = () =>
  useContactWrite((channel_ids: string[]) => api.post<CheckOut>("/api/wa/check", { channel_ids }), true);

export interface ExtractedContact {
  name: string;
  role: string | null;
  phones: string[];
  phones_e164?: string[];
  emails: string[];
  confidence: number;
  flags?: string[];
  existing?: unknown;
}

/** POST /api/ai/extract-contacts: people, phones and e-mails from pasted text (AI; may be 503). */
export function useExtractContacts() {
  return useMutation({
    mutationFn: async (body: { text: string; company_id?: string | null }) => {
      const res = await api.post<AiResult>("/api/ai/extract-contacts", body);
      const raw = (res?.output as { contacts?: ExtractedContact[] } | undefined)?.contacts ?? [];
      return raw.filter((c) => c && (c.name || c.phones?.length || c.emails?.length));
    },
    meta: { silent: true },
  });
}
