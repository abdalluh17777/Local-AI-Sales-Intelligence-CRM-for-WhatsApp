// Sidebar badges: GET /api/today/badges → {today, overdue, inbox_unread, needs_attention}. Polled every 30 s and
// refreshed (debounced) on the live events that change them. A 404 (older API) answers null: no badges, no polling.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { isUnavailable } from "@/features/shared-wa/api";
import { api, isApiError } from "@/lib/api/client";
import { useLiveEvents } from "@/lib/live/hooks";

export interface TodayBadges {
  today: number;
  overdue: number;
  inbox_unread: number;
  needs_attention: number;
}

export const badgeKeys = { all: ["today", "badges"] as const };

/** Live event types after which the counts may have changed. */
const REFRESH_ON = /^(inbox\.|notification$|task\.|tasks\.|ai\.suggestion|contact\.opted_out|shift\.)/;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

export function parseBadges(data: unknown): TodayBadges {
  const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  return {
    today: num(d.today),
    overdue: num(d.overdue),
    inbox_unread: num(d.inbox_unread),
    needs_attention: num(d.needs_attention),
  };
}

export function useTodayBadges(): TodayBadges | null {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: badgeKeys.all,
    queryFn: async ({ signal }): Promise<TodayBadges | null> => {
      try {
        return parseBadges(await api.get<unknown>("/api/today/badges", { signal }));
      } catch (err) {
        if (isUnavailable(err) || (isApiError(err) && err.status === 422)) return null;
        throw err;
      }
    },
    refetchInterval: (q) => (q.state.data === null ? false : 30_000),
    staleTime: 10_000,
    retry: false,
    meta: { silent: true },
  });

  // The API caches the counts for 15 s: refresh shortly after an event, and once more when that cache has expired.
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  useLiveEvents("*", (_payload, event) => {
    if (!REFRESH_ON.test(event.type) || query.data === null) return;
    timers.current.forEach(clearTimeout);
    const refresh = () => void qc.invalidateQueries({ queryKey: badgeKeys.all });
    timers.current = [setTimeout(refresh, 400), setTimeout(refresh, 16_000)];
  });

  return query.data ?? null;
}
