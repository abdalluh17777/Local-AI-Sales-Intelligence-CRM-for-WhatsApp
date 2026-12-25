import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { invalidateCrm, isUnavailable } from "@/features/shared-crm/api";
import type {
  BulkAction,
  BulkResult,
  Company,
  CompanyCreate,
  CompanyDetail,
  CompanyPatch,
  Duplicates,
  MemoryDoc,
  MemoryList,
  MergeRequest,
  MergeResult,
  Page,
} from "@/features/shared-crm/types";
import { api, listItems } from "@/lib/api/client";
import type { components } from "@/lib/api/types.gen";

/** Filters of GET /api/companies (and the export endpoints, which accept the same names). */
export interface CompanyFilter {
  q?: string;
  audit_class?: string[];
  city?: string[];
  lifecycle_stage?: string[];
  tag?: string[];
  owner_user_id?: string;
  has_verified_mobile?: boolean;
  is_archived?: boolean;
  targeting_decision?: string;
  min_score?: number;
}

export interface CompanyQuery extends CompanyFilter {
  page?: number;
  page_size?: number;
  sort?: string;
}

export const companyKeys = {
  all: ["companies"] as const,
  list: (q: CompanyQuery) => ["companies", "list", q] as const,
  detail: (id: string) => ["companies", "detail", id] as const,
  cities: ["companies", "cities"] as const,
  verified: ["companies", "verified-mobile"] as const,
  duplicates: (archived: boolean) => ["companies", "duplicates", archived] as const,
  customValues: (id: string) => ["companies", "custom-values", id] as const,
  memory: (id: string) => ["companies", "memory", id] as const,
};

const enc = encodeURIComponent;

export function useCompanies(query: CompanyQuery, enabled = true) {
  return useQuery({
    queryKey: companyKeys.list(query),
    queryFn: ({ signal }) => api.get<Page<Company>>("/api/companies", { query: { ...query }, signal }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Every city of the active companies with its count, most companies first (GET /api/companies/facets, cached for
 *  5 minutes). */
export function useCompanyCities() {
  return useQuery({
    queryKey: companyKeys.cities,
    queryFn: async ({ signal }) => {
      const facets = await api.get<CompanyFacets>("/api/companies/facets", { signal });
      return facets.cities.flatMap((f) => (f.value ? [{ city: f.value, count: f.count }] : []));
    },
    staleTime: 5 * 60_000,
    meta: { silent: true },
  });
}

export type CompanyFacets = components["schemas"]["CompanyFacetsOut"];
/** A company row for pickers: the grid columns without the research data. */
export type CompanyBrief = components["schemas"]["CompanyBriefOut"];
/** The grid filters plus `ids` (`[]` = none) and `is_archived: null` (both active and archived). */
export type CompanyBriefQuery = Omit<CompanyFilter, "is_archived"> & {
  ids?: string[];
  is_archived?: boolean | null;
  sort?: string;
};

/** Every company matching the filters (up to 20000) as brief rows (POST /api/companies/brief: no URL length cap). */
export function fetchCompanyBriefs(query: CompanyBriefQuery, signal?: AbortSignal) {
  return api.post<components["schemas"]["CompanyBriefsOut"]>("/api/companies/brief", query, { signal });
}

/** Ids of companies (active and archived) with a WhatsApp-verified mobile, for the "جوال متحقق" columns: one brief
 *  lookup. */
export function useVerifiedCompanyIds() {
  return useQuery({
    queryKey: companyKeys.verified,
    queryFn: async ({ signal }) => {
      const res = await fetchCompanyBriefs({ has_verified_mobile: true, is_archived: null }, signal);
      return new Set(res.items.map((c) => c.id));
    },
    staleTime: 60_000,
    meta: { silent: true },
  });
}

export function useCompany(id: string | undefined) {
  return useQuery({
    queryKey: companyKeys.detail(id ?? ""),
    queryFn: ({ signal }) => api.get<CompanyDetail>(`/api/companies/${enc(id ?? "")}`, { signal }),
    enabled: Boolean(id),
  });
}

export function useCreateCompany() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CompanyCreate) => api.post<Company>("/api/companies", body),
    meta: { silent: true },
    onSuccess: () => invalidateCrm(qc, "companies", "today"),
  });
}

export function useUpdateCompany() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: CompanyPatch & { id: string }) =>
      api.patch<Company>(`/api/companies/${enc(id)}`, body),
    onSuccess: (company) => {
      qc.setQueryData<CompanyDetail>(companyKeys.detail(company.id), (old) => (old ? { ...old, ...company } : old));
      invalidateCrm(qc, "companies", "today", "activities");
    },
  });
}

export function useArchiveCompany() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) =>
      api.post<Company>(`/api/companies/${enc(id)}/${archived ? "archive" : "unarchive"}`),
    onSuccess: () => invalidateCrm(qc, "companies", "today"),
  });
}

export function useBulkCompanies() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { ids: string[]; action: BulkAction; value?: string | null }) =>
      api.post<BulkResult>("/api/companies/bulk", body),
    onSuccess: () => invalidateCrm(qc, "companies", "today", "tags"),
  });
}

export function useDuplicates(includeArchived = false) {
  return useQuery({
    queryKey: companyKeys.duplicates(includeArchived),
    queryFn: ({ signal }) =>
      api.get<Duplicates>("/api/companies/duplicates", {
        query: { include_archived: includeArchived || undefined },
        signal,
      }),
  });
}

export function useMergeCompanies() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: MergeRequest) => api.post<MergeResult>("/api/companies/merge", body),
    onSuccess: () => invalidateCrm(qc),
  });
}

export function useCompanyCustomValues(id: string | undefined) {
  return useQuery({
    queryKey: companyKeys.customValues(id ?? ""),
    queryFn: ({ signal }) =>
      api.get<Record<string, unknown>>(`/api/companies/${enc(id ?? "")}/custom-values`, { signal }),
    enabled: Boolean(id),
  });
}

export function useSaveCompanyCustomValues(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      api.put<Record<string, unknown>>(`/api/companies/${enc(id)}/custom-values`, values),
    meta: { silent: true },
    onSuccess: (values) => {
      qc.setQueryData(companyKeys.customValues(id), values);
      void qc.invalidateQueries({ queryKey: companyKeys.all });
    },
  });
}

/** Company notes the model reads (GET /api/companies/{id}/memory). `null` = memory module not available. */
export function useCompanyMemory(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: companyKeys.memory(id ?? ""),
    queryFn: async ({ signal }): Promise<MemoryDoc[] | null> => {
      try {
        const res = await api.get<MemoryList | MemoryDoc[]>(`/api/companies/${enc(id ?? "")}/memory`, { signal });
        return listItems(res);
      } catch (err) {
        if (isUnavailable(err)) return null;
        throw err;
      }
    },
    enabled: Boolean(id) && enabled,
    meta: { silent: true },
  });
}

export function useAddCompanyMemory(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { title: string; body_md: string; tags?: string[] }) =>
      api.post<MemoryDoc>(`/api/companies/${enc(id)}/memory`, body),
    meta: { silent: true },
    onSuccess: () => void qc.invalidateQueries({ queryKey: companyKeys.memory(id) }),
  });
}

export function useUpdateMemoryDoc(companyId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; title?: string; body_md?: string }) =>
      api.patch<MemoryDoc>(`/api/memory/${enc(id)}`, body),
    meta: { silent: true },
    onSuccess: () => void qc.invalidateQueries({ queryKey: companyKeys.memory(companyId) }),
  });
}

// --- «طلب من الموقع»: a website request that matched this company -------------------------

/** One pending website request (CompanyOut.research_json._intake_pending). */
export interface IntakeRequest {
  id: string;
  at: string | null;
  company_name: string | null;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  note: string | null;
  matched_by: string | null;
  matched_contact_id: string | null;
  matched_contact_name: string | null;
}

export type IntakeReview = components["schemas"]["IntakeReviewOut"];

/** The pending requests of a company, oldest first (a single object from an older API counts as one). */
export function intakeRequests(company: { research_json?: Record<string, unknown> | null }): IntakeRequest[] {
  const raw = company.research_json?._intake_pending;
  const list: unknown[] = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  const s = (v: unknown) => (typeof v === "string" && v ? v : null);
  return list
    .filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === "object")
    .map((r, i) => ({
      id: s(r.id) ?? String(i),
      at: s(r.at),
      company_name: s(r.company_name),
      contact_name: s(r.contact_name),
      phone: s(r.phone),
      email: s(r.email),
      city: s(r.city),
      note: s(r.note),
      matched_by: s(r.matched_by),
      matched_contact_id: s(r.matched_contact_id),
      matched_contact_name: s(r.matched_contact_name),
    }));
}

/** «دمج» (POST /api/companies/{id}/intake/merge) or «تجاهل» (…/dismiss); the company detail is refetched. */
export function useIntakeReview(companyId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ action, body }: { action: "merge" | "dismiss"; body: { entry_id?: string | null; contact_id?: string | null; full_name?: string | null } }) =>
      api.post<IntakeReview>(`/api/companies/${enc(companyId)}/intake/${action}`, body),
    meta: { silent: true },
    onSuccess: () => invalidateCrm(qc, "companies", "contacts", "tags"),
  });
}
