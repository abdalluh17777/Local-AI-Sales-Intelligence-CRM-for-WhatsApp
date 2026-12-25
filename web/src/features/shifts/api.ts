import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { authKeys } from "@/features/auth/api";
import { api, listItems } from "@/lib/api/client";
import type { CurrentShiftResponse, EndShiftRequest, Shift } from "@/lib/api/contract";

export const shiftKeys = {
  all: ["shifts"] as const,
  current: ["shifts", "current"] as const,
  list: (limit: number) => ["shifts", "list", limit] as const,
};

export function useCurrentShift() {
  return useQuery({
    queryKey: shiftKeys.current,
    queryFn: async ({ signal }) => {
      const res = await api.get<CurrentShiftResponse>("/api/shifts/current", { signal });
      return res?.shift ?? null;
    },
    refetchInterval: 60_000,
  });
}

/** GET /api/shifts returns {items:[…]} or a bare array; both are accepted. */
export function useShifts(limit = 50) {
  return useQuery({
    queryKey: shiftKeys.list(limit),
    queryFn: async ({ signal }) =>
      listItems(await api.get<{ items: Shift[] } | Shift[]>("/api/shifts", { query: { limit }, signal })),
  });
}

export function useStartShift() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<Shift>("/api/shifts/start"),
    onSuccess: (shift) => {
      qc.setQueryData(shiftKeys.current, shift ?? null);
      void qc.invalidateQueries({ queryKey: shiftKeys.all });
      void qc.invalidateQueries({ queryKey: authKeys.me });
    },
  });
}

export function useEndShift() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: EndShiftRequest & { id: string }) =>
      api.post<Shift>(`/api/shifts/${encodeURIComponent(id)}/end`, body),
    onSuccess: () => {
      qc.setQueryData(shiftKeys.current, null);
      void qc.invalidateQueries({ queryKey: shiftKeys.all });
      void qc.invalidateQueries({ queryKey: authKeys.me });
    },
  });
}
