// Query keys and hooks shared by the screens: WhatsApp accounts, template options, company/contact pickers,
// users, proofreading. Domain hooks live in features/<domain>/api.ts; every hook calls the API through `api.*`.

import { keepPreviousData, useMutation, useQuery, type QueryClient } from "@tanstack/react-query";

import { useCurrentUser } from "@/features/auth/api";
import { useHealth } from "@/features/health/api";
import { findComponent } from "@/features/health/model";
import type {
  AiResult,
  Contact,
  Page,
  ProofreadIn,
  SearchCompany,
  SearchOut,
  Template,
  UserBrief,
  WaAccount,
} from "@/features/shared-wa/types";
import { api, isApiError, listItems } from "@/lib/api/client";

export const waKeys = {
  accounts: ["wa", "accounts"] as const,
  account: (id: string) => ["wa", "accounts", id] as const,
  qr: (id: string) => ["wa", "accounts", id, "qr"] as const,
  blocklist: (params: Record<string, unknown>) => ["blocklist", params] as const,
  templateOptions: (purpose: string) => ["templates", "options", purpose] as const,
  companySearch: (q: string) => ["search", "wa-picker", q] as const,
  companyContacts: (companyId: string) => ["contacts", "by-company", companyId] as const,
  users: ["users", "options", "wa"] as const,
};

/** Status codes that mean "this optional feature is not there" (not built yet, gateway/AI down). */
export function isUnavailable(err: unknown): boolean {
  return isApiError(err) && (err.status === 404 || err.status === 405 || err.status === 501 || err.status === 503);
}

/** True when the error is an API error with this code (e.g. "opted_out", "window_too_small"). */
export function hasCode(err: unknown, code: string): boolean {
  return isApiError(err) && err.code === code;
}

/** Detail object of an API error (or {}). */
export function errorDetail<T extends object>(err: unknown): Partial<T> {
  if (isApiError(err) && err.detail && typeof err.detail === "object") return err.detail;
  return {};
}

/** URL with query parameters for links that the browser opens itself (CSV downloads). */
export function urlWith(path: string, params: Record<string, string | number | boolean | null | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    qs.append(k, String(v));
  }
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

// --- WhatsApp accounts ---------------------------------------------------------------------------------------

/** GET /api/wa/accounts (bare array) with today's sends and caps. */
export function useWaAccounts(options: { refetchInterval?: number } = {}) {
  return useQuery({
    queryKey: waKeys.accounts,
    queryFn: async ({ signal }) => listItems(await api.get<WaAccount[] | Page<WaAccount>>("/api/wa/accounts", { signal })),
    staleTime: 10_000,
    refetchInterval: options.refetchInterval,
  });
}

/** The gateway's fake driver is on (FAKE_WA=1): `/api/health` → components.gateway.fake. */
export function useGatewayFake(): boolean {
  const health = useHealth();
  const c = findComponent(health.data, ["gateway", "whatsapp", "wa"]);
  return Boolean(c && c.fake === true);
}

// --- templates (options for pickers) -------------------------------------------------------------------------

/** Active templates for pickers; `purpose` filters on the server (comma separated or "" for all). */
export function useTemplateOptions(purpose = "") {
  return useQuery({
    queryKey: waKeys.templateOptions(purpose),
    queryFn: async ({ signal }) => {
      const purposes = purpose ? purpose.split(",") : [];
      const data = await api.get<Page<Template>>("/api/templates", {
        query: { purpose: purposes, is_active: true, page_size: 200 },
        signal,
      });
      return listItems(data);
    },
    staleTime: 60_000,
    meta: { silent: true },
  });
}

// --- companies and contacts (pickers) ------------------------------------------------------------------------

/** Company search for pickers (GET /api/search?kinds=companies). Pass a debounced query. */
export function useCompanySearch(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: waKeys.companySearch(term),
    queryFn: async ({ signal }): Promise<SearchCompany[]> => {
      const data = await api.get<SearchOut>("/api/search", { query: { q: term, kinds: "companies", limit: 10 }, signal });
      return data?.companies ?? [];
    },
    enabled: term.length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    meta: { silent: true },
  });
}

/** Contacts of one company (for the contact select next to a company picker). */
export function useCompanyContacts(companyId: string | null | undefined) {
  return useQuery({
    queryKey: waKeys.companyContacts(companyId ?? ""),
    queryFn: async ({ signal }) =>
      listItems(await api.get<Page<Contact>>("/api/contacts", { query: { company_id: companyId, page_size: 100 }, signal })),
    enabled: Boolean(companyId),
    staleTime: 30_000,
    meta: { silent: true },
  });
}

// --- users ---------------------------------------------------------------------------------------------------

/** Users for assignee pickers. GET /api/users is admin-only; operators get just themselves. */
export function useUserOptions() {
  const me = useCurrentUser();
  return useQuery({
    queryKey: waKeys.users,
    queryFn: async ({ signal }): Promise<UserBrief[]> => {
      try {
        // Admins read the full list; operators the picker list (`?all=1` → active users as {id, name}).
        const admin = me?.role === "admin";
        const data = await api.get<UserBrief[] | Page<UserBrief>>("/api/users", { query: { all: admin ? undefined : 1 }, signal });
        return listItems(data)
          .map((u) => ({ ...u, is_active: u.is_active ?? true }))
          .filter((u) => u.is_active);
      } catch (err) {
        if (isApiError(err) && (err.status === 403 || err.status === 404)) return me ? [me] : [];
        throw err;
      }
    },
    staleTime: 5 * 60_000,
    meta: { silent: true },
  });
}

// --- AI ------------------------------------------------------------------------------------------------------

/** POST /api/ai/proofread → {job, output: ProofreadOutput, flags, suggestions}. Errors are shown by the caller. */
export function useProofread() {
  return useMutation({
    mutationFn: (body: ProofreadIn) => api.post<AiResult>("/api/ai/proofread", body),
    meta: { silent: true },
  });
}

/** Invalidate every query under one of these roots (only active queries refetch). */
export function invalidateRoots(qc: QueryClient, ...roots: string[]) {
  for (const r of roots) void qc.invalidateQueries({ queryKey: [r] });
}
