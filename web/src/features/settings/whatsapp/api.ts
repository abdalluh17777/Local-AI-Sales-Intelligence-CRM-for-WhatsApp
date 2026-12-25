// Hooks for الإعدادات › واتساب: account CRUD, QR/pairing link flow, disconnect/logout, live status updates.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { healthKeys } from "@/features/health/api";
import { waKeys } from "@/features/shared-wa/api";
import type { WaConnectionEvent } from "@/features/shared-wa/live";
import type {
  WaAccount,
  WaAccountCreate,
  WaAccountPatch,
  WaAccountStatus,
  WaConnectOut,
  WaPairOut,
  WaQr,
} from "@/features/shared-wa/types";
import { api } from "@/lib/api/client";
import { useLiveEvents } from "@/lib/live/hooks";

function useAccountMutation<TVars, TOut>(fn: (vars: TVars) => Promise<TOut>, silent = false) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void qc.invalidateQueries({ queryKey: waKeys.accounts }),
    meta: { silent },
  });
}

export function useCreateAccount() {
  return useAccountMutation((body: WaAccountCreate) => api.post<WaAccount>("/api/wa/accounts", body), true);
}

export function usePatchAccount(id: string) {
  return useAccountMutation((body: WaAccountPatch) => api.patch<WaAccount>(`/api/wa/accounts/${id}`, body), true);
}

export function useDeleteAccount() {
  return useAccountMutation((id: string) => api.delete<void>(`/api/wa/accounts/${id}`));
}

export function useConnect() {
  return useAccountMutation((id: string) => api.post<WaConnectOut>(`/api/wa/accounts/${id}/connect`, { method: "qr" }));
}

export function usePair() {
  return useAccountMutation(({ id, phone }: { id: string; phone: string }) => api.post<WaPairOut>(`/api/wa/accounts/${id}/pair`, { phone }), true);
}

export function useDisconnect() {
  return useAccountMutation((id: string) => api.post<WaAccount>(`/api/wa/accounts/${id}/disconnect`));
}

export function useLogout() {
  return useAccountMutation((id: string) => api.post<WaAccount>(`/api/wa/accounts/${id}/logout`));
}

/** GET /qr while the QR panel is open (the gateway keeps a QR 60 s; live events bring the next one sooner). */
export function useQr(id: string, enabled: boolean) {
  return useQuery({
    queryKey: waKeys.qr(id),
    queryFn: ({ signal }) => api.get<WaQr>(`/api/wa/accounts/${id}/qr`, { signal }),
    enabled,
    refetchInterval: enabled ? 5_000 : false,
    staleTime: 0,
    meta: { silent: true },
  });
}

/**
 * GET /status every 3 s while a link dialog is open: the API asks the gateway and corrects the row, so the dialog
 * reaches "connected" even when a live event was missed. The fresh row is written into the accounts cache.
 */
export function useAccountStatusPoll(id: string, enabled: boolean) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: [...waKeys.account(id), "status"],
    queryFn: async ({ signal }) => {
      const res = await api.get<WaAccountStatus>(`/api/wa/accounts/${id}/status`, { signal });
      qc.setQueryData<WaAccount[]>(waKeys.accounts, (old) => old?.map((x) => (x.id === id ? { ...x, ...res.account } : x)));
      return res;
    },
    enabled,
    refetchInterval: enabled ? 3_000 : false,
    staleTime: 0,
    meta: { silent: true },
  });
}

/**
 * `wa.connection` → patch the account row in the cache at once (status, phone) and refetch the list; a QR in the
 * payload replaces the cached QR of that account.
 */
export function useWaConnectionLive() {
  const qc = useQueryClient();
  useLiveEvents<WaConnectionEvent>("wa.connection", (p) => {
    if (!p || typeof p !== "object" || !p.account_id) return;
    qc.setQueryData<WaAccount[]>(waKeys.accounts, (old) =>
      old?.map((a) => (a.id === p.account_id ? { ...a, status: p.status || a.status, phone_e164: p.phone ?? a.phone_e164 } : a)),
    );
    if (p.qr || p.pairing_code) {
      qc.setQueryData<WaQr>(waKeys.qr(p.account_id), (old) => ({
        ...(old ?? {}),
        qr: p.qr ?? old?.qr ?? null,
        expires_at: p.qr_expires_at ?? old?.expires_at ?? null,
        pairing_code: p.pairing_code ?? old?.pairing_code ?? null,
      }));
    }
    void qc.invalidateQueries({ queryKey: waKeys.accounts });
    // The top-bar dots and the banner read /api/health (cached ~5 s by the API): refresh now and once more.
    void qc.invalidateQueries({ queryKey: healthKeys.all });
    window.setTimeout(() => void qc.invalidateQueries({ queryKey: healthKeys.all }), 6_000);
  });
}
