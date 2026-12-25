// TanStack Query hooks of the campaigns screens (the only place that calls `api.*` for campaigns). Monitor and
// results are untyped in OpenAPI: their shapes follow api/app/campaigns/service.py `monitor` and `results`.

import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import type { CampaignProgress, InboxStatusEvent } from "@/features/shared-wa/live";
import type {
  ApproveOut,
  AudienceFilter,
  AudienceOut,
  Campaign,
  CampaignCreate,
  CampaignPatch,
  Page,
  PlanOut,
  PreviewIn,
  PreviewOut,
  Recipient,
  RecipientPatch,
  RenderOut,
  ResumeOut,
  SendNowOut,
  Template,
  Variant,
} from "@/features/shared-wa/types";
import { api } from "@/lib/api/client";
import { useLiveEvents } from "@/lib/live/hooks";

const enc = encodeURIComponent;

// --- untyped responses ---------------------------------------------------------------------------------------

export interface MonitorNextSend {
  scheduled_send_id: string;
  recipient_id: string;
  company_name: string | null;
  send_at: string;
  wa_account_id: string | null;
  status: string;
  attempts: number;
  last_error: string | null;
  overdue: boolean;
}

export interface MonitorPoint {
  hour: string;
  planned: number;
  sent: number;
}

export interface MonitorLog {
  at: string;
  message_id: string;
  conversation_id: string | null;
  company_name: string | null;
  status: string;
  recipient_status: string | null;
  error: string | null;
}

export interface MonitorAccount {
  id: string;
  label: string;
  status: string;
  sends_today: number;
  cap_today: number;
  consecutive_failures: number;
}

export interface CampaignMonitor {
  campaign: { id: string; name: string; status: string };
  status: string;
  pause_reason: string | null;
  pause_reason_ar: string | null;
  kill_switch: boolean;
  counts: Record<string, number>;
  remaining: number;
  next_sends: MonitorNextSend[];
  timeline: MonitorPoint[];
  recent: MonitorLog[];
  accounts: MonitorAccount[];
}

export interface FunnelCounts {
  recipients: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  opted_out: number;
  failed: number;
  reply_rate: number | null;
  read_rate: number | null;
}

export interface VariantResult extends FunnelCounts {
  variant_id: string | null;
  label: string;
}

export interface CampaignResults {
  campaign: { id: string; name: string; status: string };
  funnel: FunnelCounts;
  by_variant: VariantResult[];
  excluded: Record<string, number>;
  counts: Record<string, number>;
}

export interface CampaignListQuery {
  status?: string[];
  page: number;
  page_size: number;
}

export interface RecipientQuery {
  status?: string[];
  color?: string[];
  page: number;
  page_size: number;
}

/** Schedule overrides sent to POST /plan (the same fields as PATCH). */
export type PlanIn = CampaignPatch;

// --- keys --------------------------------------------------------------------------------------------------------

export const campaignKeys = {
  all: ["campaigns"] as const,
  lists: ["campaigns", "list"] as const,
  list: (q: CampaignListQuery) => ["campaigns", "list", q] as const,
  detail: (id: string) => ["campaigns", "detail", id] as const,
  recipientsOf: (id: string) => ["campaigns", "recipients", id] as const,
  recipients: (id: string, q: RecipientQuery) => ["campaigns", "recipients", id, q] as const,
  monitor: (id: string) => ["campaigns", "monitor", id] as const,
  results: (id: string) => ["campaigns", "results", id] as const,
  template: (id: string) => ["templates", "campaign-wizard", id] as const,
  /** The audience step's saved selection, read once per visit (outside "campaigns"/"companies", so their
   *  invalidations do not re-read up to 20000 ids). */
  selection: (visit: number) => ["audience-selection", visit] as const,
};

// --- campaigns -----------------------------------------------------------------------------------------------

export function useCampaigns(q: CampaignListQuery) {
  return useQuery({
    queryKey: campaignKeys.list(q),
    queryFn: ({ signal }) =>
      api.get<Page<Campaign>>("/api/campaigns", { query: { status: q.status, page: q.page, page_size: q.page_size }, signal }),
    placeholderData: keepPreviousData,
  });
}

export function useCampaign(id: string | undefined) {
  return useQuery({
    queryKey: campaignKeys.detail(id ?? ""),
    queryFn: ({ signal }) => api.get<Campaign>(`/api/campaigns/${enc(id ?? "")}`, { signal }),
    enabled: Boolean(id),
  });
}

function useInvalidateCampaigns() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: campaignKeys.all });
}

export function useCreateCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CampaignCreate) => api.post<Campaign>("/api/campaigns", body),
    meta: { silent: true },
    onSuccess: (c) => {
      qc.setQueryData(campaignKeys.detail(c.id), c);
      void qc.invalidateQueries({ queryKey: campaignKeys.lists });
    },
  });
}

/** PATCH /api/campaigns/{id}; the cache gets the returned campaign right away. Errors are shown by the step. */
export function useUpdateCampaign(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CampaignPatch) => api.patch<Campaign>(`/api/campaigns/${enc(id)}`, body),
    meta: { silent: true },
    onSuccess: (c) => {
      qc.setQueryData(campaignKeys.detail(id), c);
      void qc.invalidateQueries({ queryKey: campaignKeys.lists });
    },
  });
}

export function useDeleteCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/campaigns/${enc(id)}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: campaignKeys.lists }),
  });
}

/** POST /audience: replaces the recipients; the summary is kept in the campaign's stats_json.audience. */
export function useSetAudience() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, filter }: { id: string; filter: AudienceFilter }) =>
      api.post<AudienceOut>(`/api/campaigns/${enc(id)}/audience`, { filter }),
    meta: { silent: true },
    onSuccess: (result, { id, filter }) => {
      qc.setQueryData<Campaign>(campaignKeys.detail(id), (old) =>
        old
          ? {
              ...old,
              audience_filter_json: filter,
              stats_json: { ...old.stats_json, audience: result },
              counts: { ...old.counts, total: result.total },
            }
          : old,
      );
      void qc.invalidateQueries({ queryKey: campaignKeys.all });
    },
  });
}

export function usePlanCampaign(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: PlanIn) => api.post<PlanOut>(`/api/campaigns/${enc(id)}/plan`, body),
    meta: { silent: true },
    onSuccess: (plan, body) => {
      const summary = {
        planned: plan.planned,
        capacity: plan.capacity,
        first_send_at: plan.first_send_at,
        last_send_at: plan.last_send_at,
      };
      qc.setQueryData<Campaign>(campaignKeys.detail(id), (old) =>
        old ? ({ ...old, ...body, stats_json: { ...old.stats_json, plan: summary } } as Campaign) : old,
      );
      void qc.invalidateQueries({ queryKey: campaignKeys.all });
    },
  });
}

export function useRenderCampaign(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<RenderOut>(`/api/campaigns/${enc(id)}/render`),
    meta: { silent: true },
    onSuccess: (res) => {
      qc.setQueryData<Campaign>(campaignKeys.detail(id), (old) =>
        old
          ? {
              ...old,
              status: old.status === "draft" ? "review" : old.status,
              counts: res.counts,
              stats_json: { ...old.stats_json, render: { green: res.green, yellow: res.yellow, red: res.red } },
            }
          : old,
      );
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: campaignKeys.all }),
  });
}

// --- recipients ------------------------------------------------------------------------------------------------

export function useRecipients(id: string | undefined, q: RecipientQuery, options: { enabled?: boolean; refetchInterval?: number } = {}) {
  return useQuery({
    queryKey: campaignKeys.recipients(id ?? "", q),
    queryFn: ({ signal }) =>
      api.get<Page<Recipient>>(`/api/campaigns/${enc(id ?? "")}/recipients`, {
        query: { status: q.status, color: q.color, page: q.page, page_size: q.page_size },
        signal,
      }),
    enabled: Boolean(id) && (options.enabled ?? true),
    placeholderData: keepPreviousData,
    refetchInterval: options.refetchInterval,
  });
}

/** Totals per colour for the review grid's filter chips (one page_size=1 request per colour). */
export function useColorTotals(id: string, status: string[] | undefined, enabled: boolean) {
  const colors = ["green", "yellow", "red"] as const;
  const results = useQueries({
    queries: colors.map((color) => ({
      queryKey: campaignKeys.recipients(id, { status, color: [color], page: 1, page_size: 1 }),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.get<Page<Recipient>>(`/api/campaigns/${enc(id)}/recipients`, {
          query: { status, color, page: 1, page_size: 1 },
          signal,
        }),
      enabled,
      meta: { silent: true },
    })),
  });
  const out: Record<string, number | undefined> = {};
  colors.forEach((c, i) => (out[c] = results[i]?.data?.total));
  return out;
}

export function usePatchRecipient(campaignId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ rid, ...body }: RecipientPatch & { rid: string }) =>
      api.patch<Recipient>(`/api/campaigns/${enc(campaignId)}/recipients/${enc(rid)}`, body),
    meta: { silent: true },
    onSuccess: (row) => {
      qc.setQueriesData<Page<Recipient>>({ queryKey: campaignKeys.recipientsOf(campaignId) }, (old) =>
        old ? { ...old, items: old.items.map((r) => (r.id === row.id ? row : r)) } : old,
      );
      void qc.invalidateQueries({ queryKey: campaignKeys.recipientsOf(campaignId) });
      void qc.invalidateQueries({ queryKey: campaignKeys.detail(campaignId) });
    },
  });
}

export function useApproveAllGreen(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<ApproveOut>(`/api/campaigns/${enc(id)}/approve-all-green`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: campaignKeys.all }),
  });
}

// --- launch and control ---------------------------------------------------------------------------------------

export function useLaunchCampaign(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<Campaign>(`/api/campaigns/${enc(id)}/launch`),
    meta: { silent: true },
    onSuccess: (c) => {
      qc.setQueryData(campaignKeys.detail(id), c);
      void qc.invalidateQueries({ queryKey: campaignKeys.all });
    },
  });
}

function useControl<T>(id: string, action: string) {
  const invalidate = useInvalidateCampaigns();
  return useMutation({
    mutationFn: () => api.post<T>(`/api/campaigns/${enc(id)}/${action}`),
    onSettled: invalidate,
  });
}

export const usePauseCampaign = (id: string) => useControl<Campaign>(id, "pause");
export const useResumeCampaign = (id: string) => useControl<ResumeOut>(id, "resume");
export const useAbortCampaign = (id: string) => useControl<Campaign>(id, "abort");

/** POST /send-next-now; the monitor shows the result or the error itself. */
export function useSendNextNow(id: string) {
  const invalidate = useInvalidateCampaigns();
  return useMutation({
    mutationFn: () => api.post<SendNowOut>(`/api/campaigns/${enc(id)}/send-next-now`),
    meta: { silent: true },
    onSettled: invalidate,
  });
}

export function useRerunExcluded(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<Campaign>(`/api/campaigns/${enc(id)}/rerun-excluded`),
    onSuccess: (c) => {
      qc.setQueryData(campaignKeys.detail(c.id), c);
      void qc.invalidateQueries({ queryKey: campaignKeys.lists });
    },
  });
}

export function useCampaignMonitor(id: string, running: boolean) {
  return useQuery({
    queryKey: campaignKeys.monitor(id),
    queryFn: ({ signal }) => api.get<CampaignMonitor>(`/api/campaigns/${enc(id)}/monitor`, { signal }),
    refetchInterval: running ? 15_000 : false,
    meta: { silent: true },
  });
}

export function useCampaignResults(id: string, enabled: boolean) {
  return useQuery({
    queryKey: campaignKeys.results(id),
    queryFn: ({ signal }) => api.get<CampaignResults>(`/api/campaigns/${enc(id)}/results`, { signal }),
    enabled,
    meta: { silent: true },
  });
}

// --- templates and companies (read for the wizard) -------------------------------------------------------------

export function useTemplateDetail(id: string | null | undefined) {
  return useQuery({
    queryKey: campaignKeys.template(id ?? ""),
    queryFn: ({ signal }) => api.get<Template>(`/api/templates/${enc(id ?? "")}`, { signal }),
    enabled: Boolean(id),
    meta: { silent: true },
  });
}

export function usePatchVariantWeight() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tid, vid, weight }: { tid: string; vid: string; weight: number }) =>
      api.patch<Variant>(`/api/templates/${enc(tid)}/variants/${enc(vid)}`, { weight }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["templates"] }),
  });
}

export function useTemplatePreview() {
  return useMutation({
    mutationFn: ({ tid, ...body }: PreviewIn & { tid: string }) =>
      api.post<PreviewOut>(`/api/templates/${enc(tid)}/preview`, body),
    meta: { silent: true },
  });
}

// --- live --------------------------------------------------------------------------------------------------------

/**
 * `campaign.progress` updates the list rows and the campaign in place (no refetch flicker); for the open campaign
 * (`id`) the monitor and the recipient pages refetch, and `inbox.status` of its messages refreshes the ticks.
 */
export function useCampaignLive(id?: string) {
  const qc = useQueryClient();
  useLiveEvents<CampaignProgress>("campaign.progress", (p) => {
    if (!p?.campaign_id) return;
    const patch = (c: Campaign): Campaign =>
      c.id === p.campaign_id ? { ...c, status: p.status ?? c.status, counts: p.counts ?? c.counts } : c;
    qc.setQueriesData<Page<Campaign>>({ queryKey: campaignKeys.lists }, (old) =>
      old?.items ? { ...old, items: old.items.map(patch) } : old,
    );
    qc.setQueryData<Campaign>(campaignKeys.detail(p.campaign_id), (old) => (old ? patch(old) : old));
    if (id && p.campaign_id === id) {
      qc.setQueryData<CampaignMonitor>(campaignKeys.monitor(id), (old) =>
        old ? { ...old, status: p.status ?? old.status, counts: p.counts ?? old.counts } : old,
      );
      void qc.invalidateQueries({ queryKey: campaignKeys.monitor(id) });
      void qc.invalidateQueries({ queryKey: campaignKeys.recipientsOf(id) });
    }
  });
  useLiveEvents<InboxStatusEvent>("inbox.status", (p) => {
    if (!id || p?.campaign_id !== id) return;
    void qc.invalidateQueries({ queryKey: campaignKeys.monitor(id) });
    void qc.invalidateQueries({ queryKey: campaignKeys.recipientsOf(id) });
  });
}
