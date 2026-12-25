import { useQuery, useQueryClient } from "@tanstack/react-query";

import { isUnavailable } from "@/features/shared-crm/api";
import type { Conversation, Digest, NewToContact, Task } from "@/features/shared-crm/types";
import { api, isApiError } from "@/lib/api/client";

export const todayKeys = {
  all: ["today"] as const,
  main: ["today", "main"] as const,
  inbox: ["today", "inbox"] as const,
  digest: ["today", "digest"] as const,
};

export interface TodayKpis {
  awaitingReplies: number | null;
  followupsToday: number | null;
  overdue: number | null;
  scheduledToday: number | null;
  replyRate7d: number | null;
}

export interface TodayData {
  kpis: Record<string, unknown>;
  dueTasks: Task[];
  overdue: Task[];
  newToContact: NewToContact[];
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** GET /api/today, tolerant: {kpis, lanes:{due_tasks, overdue, new_to_contact}} (missing parts → empty). */
export function parseToday(data: unknown): TodayData {
  const root = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const kpis = (root.kpis && typeof root.kpis === "object" ? root.kpis : root) as Record<string, unknown>;
  const lanes = (root.lanes && typeof root.lanes === "object" ? root.lanes : {}) as Record<string, unknown>;
  return {
    kpis,
    dueTasks: arr<Task>(lanes.due_tasks),
    overdue: arr<Task>(lanes.overdue),
    newToContact: arr<NewToContact>(lanes.new_to_contact),
  };
}

export interface TodayInboxData {
  repliesWaiting: Conversation[];
  awaitingCount: number | null;
  scheduledToday: number | null;
  sentToday: number | null;
  replyRate7d: number | null;
}

/** KPI strip from both endpoints: /api/today/inbox (WhatsApp numbers) wins, /api/today fills the rest. */
export function todayKpis(today: TodayData | null, inbox: TodayInboxData | null): TodayKpis {
  const k = today?.kpis ?? {};
  return {
    awaitingReplies: inbox ? inbox.repliesWaiting.length : num(k.awaiting_replies ?? k.replies_waiting),
    followupsToday: num(k.followups_today ?? k.due_tasks ?? k.followups_due),
    overdue: num(k.overdue ?? k.overdue_tasks),
    scheduledToday: inbox?.scheduledToday ?? num(k.scheduled_today ?? k.scheduled_sends_today),
    replyRate7d: inbox?.replyRate7d ?? num(k.reply_rate_7d ?? k.reply_rate),
  };
}

/** `data === null` means the endpoint does not exist yet (404): the page shows "غير متاح بعد". */
export function useToday() {
  return useQuery({
    queryKey: todayKeys.main,
    queryFn: async ({ signal }) => {
      try {
        return parseToday(await api.get<unknown>("/api/today", { signal }));
      } catch (err) {
        if (isApiError(err) && err.status === 404) return null;
        throw err;
      }
    },
    // Poll only once the endpoint exists (null = 404, not built yet).
    refetchInterval: (query) => (query.state.data === null ? false : 60_000),
  });
}

/** GET /api/today/inbox (WhatsApp package). Any failure → null: the lane says "غير متاح بعد", quietly. */
export function useTodayInbox() {
  return useQuery({
    queryKey: todayKeys.inbox,
    queryFn: async ({ signal }): Promise<TodayInboxData | null> => {
      try {
        const d = await api.get<Record<string, unknown>>("/api/today/inbox", { signal });
        return {
          repliesWaiting: arr<Conversation>(d?.replies_waiting),
          awaitingCount: num(d?.awaiting_count),
          scheduledToday: num(d?.scheduled_today),
          sentToday: num(d?.sent_today),
          replyRate7d: num(d?.reply_rate_7d),
        };
      } catch (err) {
        if (isApiError(err) && err.status === 401) throw err;
        return null;
      }
    },
    refetchInterval: (query) => (query.state.data === null ? false : 60_000),
    retry: false,
    meta: { silent: true },
  });
}

/** GET /api/ai/digest (cached per day by the API). 404/503 → null (the card is hidden). */
export function useDigest() {
  return useQuery({
    queryKey: todayKeys.digest,
    queryFn: async ({ signal }): Promise<Digest | null> => {
      try {
        return await api.get<Digest>("/api/ai/digest", { signal });
      } catch (err) {
        if (isUnavailable(err) || (isApiError(err) && err.status >= 500)) return null;
        throw err;
      }
    },
    staleTime: 30 * 60_000,
    retry: false,
    meta: { silent: true },
  });
}

/** Regenerates today's digest (GET ?refresh=true) and stores it in the cache. */
export function useRefreshDigest() {
  const qc = useQueryClient();
  return async () => {
    try {
      const d = await api.get<Digest>("/api/ai/digest", { query: { refresh: true } });
      qc.setQueryData(todayKeys.digest, d);
    } catch (err) {
      if (isUnavailable(err)) qc.setQueryData(todayKeys.digest, null);
      throw err;
    }
  };
}
