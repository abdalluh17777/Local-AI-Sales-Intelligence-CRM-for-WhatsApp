import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import type { Health } from "@/lib/api/contract";

export const healthKeys = {
  all: ["health"] as const,
};

/**
 * Phone numbers of the WhatsApp accounts (id → E.164) for the top-bar tooltips: `/health` needs no session and so
 * carries no phones; `/api/wa/accounts` does. Silent: the dots work without it.
 */
export function useWaPhones(): ReadonlyMap<string, string> | undefined {
  const q = useQuery({
    queryKey: ["wa", "accounts", "phones"] as const,
    queryFn: async ({ signal }) => {
      const data = await api.get<unknown>("/api/wa/accounts", { signal });
      const list = Array.isArray(data) ? data : data && typeof data === "object" && Array.isArray((data as { items?: unknown }).items) ? (data as { items: unknown[] }).items : [];
      const out = new Map<string, string>();
      for (const a of list as Record<string, unknown>[]) {
        const phone = a.phone_e164 ?? a.phone;
        if ((typeof a.id === "string" || typeof a.id === "number") && typeof phone === "string" && phone) out.set(String(a.id), phone);
      }
      return out;
    },
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: false,
    meta: { silent: true },
  });
  return q.data;
}

/** GET /api/health (no auth). Polled every 15 s for the top-bar dots and the banner. */
export function useHealth() {
  return useQuery({
    queryKey: healthKeys.all,
    queryFn: ({ signal }) => api.get<Health>("/api/health", { signal, silent401: true }),
    refetchInterval: 15_000,
    staleTime: 10_000,
    retry: false,
    meta: { silent: true },
  });
}
