// Inbox data: conversation list (infinite, server-filtered), thread (cursor paging with `before`), send, read,
// assign, state, attach, attachments, side-panel records, AI suggestions and jobs, quick-reply previews.

import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";

import type {
  AcceptIn,
  AiResult,
  Attachment,
  CompanyDetail,
  Conversation,
  ConversationDetail,
  Deal,
  DecisionOut,
  Message,
  Page,
  PreviewIn,
  PreviewOut,
  ReleaseHoldOut,
  SendIn,
  SendOut,
  SuggestionList,
  Task,
} from "@/features/shared-wa/types";
import { badgeKeys } from "@/features/today/badges";
import { api } from "@/lib/api/client";

export interface InboxFilters {
  q?: string;
  state?: string;
  account_id?: string;
  intent?: string;
  assigned_user_id?: string;
  unread?: boolean;
  unknown?: boolean;
  company_id?: string;
}

export const inboxKeys = {
  all: ["conversations"] as const,
  lists: ["conversations", "inbox"] as const,
  list: (f: InboxFilters) => ["conversations", "inbox", f] as const,
  unknownCount: ["conversations", "unknown-count"] as const,
  thread: (id: string) => ["conversations", "thread", id] as const,
  suggestions: (id: string) => ["ai", "suggestions", "conversation", id] as const,
  company: (id: string) => ["companies", id, "inbox-card"] as const,
  deals: (companyId: string) => ["deals", "inbox", companyId] as const,
  tasks: (companyId: string) => ["tasks", "inbox", companyId] as const,
};

const PAGE_SIZE = 30;

/** GET /api/conversations (or /unknown for the unknown-number lane), 30 per page, newest activity first. */
export function useConversations(filters: InboxFilters) {
  return useInfiniteQuery({
    queryKey: inboxKeys.list(filters),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => {
      const { unknown, unread, ...rest } = filters;
      return api.get<Page<Conversation>>(unknown && !rest.q && !rest.state && !rest.intent ? "/api/conversations/unknown" : "/api/conversations", {
        query: { ...rest, unknown: unknown ? 1 : undefined, unread: unread ? 1 : undefined, page: pageParam, page_size: PAGE_SIZE },
        signal,
      });
    },
    getNextPageParam: (last) => (last.page * last.page_size < last.total ? last.page + 1 : undefined),
    staleTime: 15_000,
  });
}

/** Number of conversations in the unknown-number lane. */
export function useUnknownCount() {
  return useQuery({
    queryKey: inboxKeys.unknownCount,
    queryFn: async ({ signal }) => (await api.get<Page<Conversation>>("/api/conversations/unknown", { query: { page_size: 1 }, signal })).total,
    staleTime: 30_000,
    meta: { silent: true },
  });
}

const THREAD_PAGE = 40;

/** GET /api/conversations/{id}: newest page first, older pages through `before` (pages are older-first in `pages`). */
export function useThread(id: string | undefined) {
  return useInfiniteQuery({
    queryKey: inboxKeys.thread(id ?? ""),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api.get<ConversationDetail>(`/api/conversations/${id}`, { query: { limit: THREAD_PAGE, before: pageParam }, signal }),
    getNextPageParam: (last) => (last.has_more && last.next_before ? last.next_before : undefined),
    enabled: Boolean(id),
    staleTime: 10_000,
  });
}

/** Messages of a thread, oldest → newest, from all loaded pages. */
export function threadMessages(data: InfiniteData<ConversationDetail> | undefined): Message[] {
  if (!data) return [];
  return [...data.pages].reverse().flatMap((p) => p.messages);
}

/** Patch one message in every loaded page of a thread (live status / reaction updates). */
export function patchThreadMessage(qc: QueryClient, conversationId: string, messageId: string, patch: Partial<Message>) {
  qc.setQueryData<InfiniteData<ConversationDetail>>(inboxKeys.thread(conversationId), (old) =>
    old
      ? {
          ...old,
          pages: old.pages.map((p) => ({ ...p, messages: p.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)) })),
        }
      : old,
  );
}

/** Patch a conversation in every cached list page (unread count after read, state…). */
export function patchListConversation(qc: QueryClient, conversationId: string, patch: Partial<Conversation>) {
  qc.setQueriesData<InfiniteData<Page<Conversation>>>({ queryKey: inboxKeys.lists }, (old) =>
    old
      ? {
          ...old,
          pages: old.pages.map((p) => ({ ...p, items: p.items.map((c) => (c.id === conversationId ? { ...c, ...patch } : c)) })),
        }
      : old,
  );
}

function invalidateConversation(qc: QueryClient, id: string) {
  void qc.invalidateQueries({ queryKey: inboxKeys.thread(id) });
  void qc.invalidateQueries({ queryKey: inboxKeys.lists });
}

/** Append a message to the newest loaded page of a thread unless it is already there (send result, live). */
export function appendThreadMessage(qc: QueryClient, conversationId: string, message: Message) {
  qc.setQueryData<InfiniteData<ConversationDetail>>(inboxKeys.thread(conversationId), (old) => {
    if (!old?.pages.length || old.pages.some((p) => p.messages.some((m) => m.id === message.id))) return old;
    const [newest, ...rest] = old.pages;
    return newest ? { ...old, pages: [{ ...newest, messages: [...newest.messages, message] }, ...rest] } : old;
  });
}

/**
 * POST /api/conversations/{id}/messages. The API waits until 20 s after the account's previous outbound message
 * (humanised gap, SPEC 11) plus a 3–8 s typing delay, so a send can take up to ~30 s: the composer shows a pending
 * bubble meanwhile. Warnings (outside hours, kill switch on) come back in `warnings`.
 */
export function useSendMessage(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SendIn) => api.post<SendOut>(`/api/conversations/${conversationId}/messages`, body),
    onSuccess: (res) => {
      if (res?.message) appendThreadMessage(qc, conversationId, res.message);
      invalidateConversation(qc, conversationId);
    },
    meta: { silent: true },
  });
}

function afterHoldDecision(qc: QueryClient, conversationId: string) {
  invalidateConversation(qc, conversationId);
  void qc.invalidateQueries({ queryKey: badgeKeys.all });
  void qc.invalidateQueries({ queryKey: ["campaigns"] });
  void qc.invalidateQueries({ queryKey: ["enrollments"] });
  void qc.invalidateQueries({ queryKey: ["contacts"] });
}

/** POST /api/conversations/{id}/opt-out {confirm: true, reason?}: blocklist, consent opted_out, held sends cancelled. */
export function useConfirmOptOut(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reason: string | null) =>
      api.post<Conversation>(`/api/conversations/${conversationId}/opt-out`, { confirm: true, reason: reason || null }),
    onSuccess: (conv) => {
      if (conv && typeof conv === "object") patchListConversation(qc, conversationId, { ...conv, needs_attention: false });
      afterHoldDecision(qc, conversationId);
    },
    meta: { silent: true },
  });
}

/**
 * POST /api/conversations/{id}/release-hold {resume}: not an opt-out. resume=false treats the message as a normal
 * reply (held sends cancelled, enrollments stopped); resume=true puts the held sends back on schedule.
 */
export function useReleaseHold(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (resume: boolean) => api.post<ReleaseHoldOut>(`/api/conversations/${conversationId}/release-hold`, { resume }),
    onSuccess: (res) => {
      if (res?.conversation) patchListConversation(qc, conversationId, { ...res.conversation, needs_attention: false });
      afterHoldDecision(qc, conversationId);
    },
    meta: { silent: true },
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<{ unread_count: number }>(`/api/conversations/${id}/read`),
    onSuccess: (_r, id) => patchListConversation(qc, id, { unread_count: 0 }),
    meta: { silent: true },
  });
}

export function useAssign(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string | null) => api.post<Conversation>(`/api/conversations/${conversationId}/assign`, { user_id: userId }),
    onSuccess: () => invalidateConversation(qc, conversationId),
  });
}

export function useSetState(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (state: string) => api.post<Conversation>(`/api/conversations/${conversationId}/state`, { state }),
    onSuccess: () => invalidateConversation(qc, conversationId),
  });
}

export function useAttach(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { company_id: string; contact_id?: string | null; contact_name?: string | null }) =>
      api.post<Conversation>(`/api/conversations/${conversationId}/attach`, body),
    onSuccess: () => {
      invalidateConversation(qc, conversationId);
      void qc.invalidateQueries({ queryKey: inboxKeys.unknownCount });
    },
    meta: { silent: true },
  });
}

/** POST /api/attachments (multipart) on the conversation's company or contact. */
export function useUploadAttachment() {
  return useMutation({
    mutationFn: ({ file, entityType, entityId }: { file: File; entityType: "company" | "contact"; entityId: string }) => {
      const form = new FormData();
      form.append("entity_type", entityType);
      form.append("entity_id", entityId);
      form.append("file", file);
      return api.post<Attachment>("/api/attachments", form);
    },
  });
}

// --- side panel records --------------------------------------------------------------------------------------

export function useCompanyCard(companyId: string | null | undefined) {
  return useQuery({
    queryKey: inboxKeys.company(companyId ?? ""),
    queryFn: ({ signal }) => api.get<CompanyDetail>(`/api/companies/${companyId}`, { signal }),
    enabled: Boolean(companyId),
    staleTime: 30_000,
    meta: { silent: true },
  });
}

export function useCompanyDeals(companyId: string | null | undefined) {
  return useQuery({
    queryKey: inboxKeys.deals(companyId ?? ""),
    queryFn: async ({ signal }) =>
      (await api.get<Page<Deal>>("/api/deals", { query: { company_id: companyId, status: "open", page_size: 5 }, signal })).items,
    enabled: Boolean(companyId),
    staleTime: 30_000,
    meta: { silent: true },
  });
}

export function useCompanyTasks(companyId: string | null | undefined) {
  return useQuery({
    queryKey: inboxKeys.tasks(companyId ?? ""),
    queryFn: async ({ signal }) =>
      (await api.get<Page<Task>>("/api/tasks", { query: { company_id: companyId, status: "open", page_size: 5, sort: "due_at" }, signal })).items,
    enabled: Boolean(companyId),
    staleTime: 30_000,
    meta: { silent: true },
  });
}

// --- AI ------------------------------------------------------------------------------------------------------

export function useSuggestions(conversationId: string | undefined) {
  return useQuery({
    queryKey: inboxKeys.suggestions(conversationId ?? ""),
    queryFn: ({ signal }) =>
      api.get<SuggestionList>("/api/ai/suggestions", { query: { conversation_id: conversationId, status: "pending", limit: 50 }, signal }),
    enabled: Boolean(conversationId),
    staleTime: 10_000,
    meta: { silent: true },
  });
}

export function useAcceptSuggestion(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: AcceptIn }) => api.post<DecisionOut>(`/api/ai/suggestions/${id}/accept`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: inboxKeys.suggestions(conversationId) });
      void qc.invalidateQueries({ queryKey: ["companies"] });
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["contacts"] });
    },
  });
}

export function useRejectSuggestion(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) => api.post<DecisionOut>(`/api/ai/suggestions/${id}/reject`, { reason: reason || null }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: inboxKeys.suggestions(conversationId) }),
  });
}

/** AI job on a conversation (triage / thread summary): errors are shown by the card (AiUnavailable). */
export function useConversationJob(path: "/api/ai/triage" | "/api/ai/thread-summary", conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<AiResult>(path, { conversation_id: conversationId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: inboxKeys.suggestions(conversationId) });
      invalidateConversation(qc, conversationId);
    },
    meta: { silent: true },
  });
}

export function useObjection() {
  return useMutation({
    mutationFn: (body: { question: string; conversation_id?: string; company_id?: string | null }) => api.post<AiResult>("/api/ai/objection", body),
    meta: { silent: true },
  });
}

export function usePreviewTemplate() {
  return useMutation({
    mutationFn: ({ templateId, body }: { templateId: string; body: PreviewIn }) => api.post<PreviewOut>(`/api/templates/${templateId}/preview`, body),
  });
}
