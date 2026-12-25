import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { moveInBoard } from "@/features/deals/helpers";
import { invalidateCrm } from "@/features/shared-crm/api";
import type {
  Attachment,
  Board,
  Deal,
  DealCreate,
  DealPatch,
  Forecast,
  Page,
  Pipeline,
  PipelineCreate,
  PipelinePatch,
  Product,
  Quote,
  QuoteCreate,
  QuotePatch,
  QuoteStatus,
  Stage,
  StageCreate,
  StagePatch,
} from "@/features/shared-crm/types";
import { api, listItems } from "@/lib/api/client";

export interface DealFilter {
  company_id?: string;
  owner_user_id?: string;
  stage_id?: string;
  plan?: string[];
  status?: string[];
  pipeline_id?: string;
  q?: string;
  page?: number;
  page_size?: number;
  sort?: string;
}

export const dealKeys = {
  all: ["deals"] as const,
  list: (f: DealFilter) => ["deals", "list", f] as const,
  board: (f: Record<string, unknown>) => ["deals", "board", f] as const,
  forecast: (f: Record<string, unknown>) => ["deals", "forecast", f] as const,
  detail: (id: string) => ["deals", "detail", id] as const,
  quotes: (dealId: string) => ["deals", "quotes", dealId] as const,
  quoteHtml: (id: string, version: string) => ["deals", "quote-html", id, version] as const,
  pipelines: ["pipelines"] as const,
  products: ["products"] as const,
};

const enc = encodeURIComponent;

// --- pipelines and products ------------------------------------------------------------------------------------

export function usePipelines() {
  return useQuery({
    queryKey: dealKeys.pipelines,
    queryFn: async ({ signal }) => listItems(await api.get<Pipeline[] | Page<Pipeline>>("/api/pipelines", { signal })),
    staleTime: 60_000,
  });
}

function usePipelineWrite<TVars, TOut>(fn: (v: TVars) => Promise<TOut>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: dealKeys.pipelines });
      void qc.invalidateQueries({ queryKey: dealKeys.all });
    },
  });
}

export const useCreatePipeline = () => usePipelineWrite((body: PipelineCreate) => api.post<Pipeline>("/api/pipelines", body));
export const useUpdatePipeline = () =>
  usePipelineWrite(({ id, ...body }: PipelinePatch & { id: string }) => api.patch<Pipeline>(`/api/pipelines/${enc(id)}`, body));
export const useDeletePipeline = () => usePipelineWrite((id: string) => api.delete<void>(`/api/pipelines/${enc(id)}`));
export const useAddStage = () =>
  usePipelineWrite(({ pipelineId, ...body }: StageCreate & { pipelineId: string }) =>
    api.post<Pipeline>(`/api/pipelines/${enc(pipelineId)}/stages`, body),
  );
export const useUpdateStage = () =>
  usePipelineWrite(({ pipelineId, stageId, ...body }: StagePatch & { pipelineId: string; stageId: string }) =>
    api.patch<Pipeline>(`/api/pipelines/${enc(pipelineId)}/stages/${enc(stageId)}`, body),
  );
export const useDeleteStage = () =>
  usePipelineWrite(({ pipelineId, stageId }: { pipelineId: string; stageId: string }) =>
    api.delete<Pipeline>(`/api/pipelines/${enc(pipelineId)}/stages/${enc(stageId)}`),
  );
export const useReorderStages = () =>
  usePipelineWrite(({ pipelineId, stage_ids }: { pipelineId: string; stage_ids: string[] }) =>
    api.post<Pipeline>(`/api/pipelines/${enc(pipelineId)}/stages/reorder`, { stage_ids }),
  );

export function useProducts() {
  return useQuery({
    queryKey: dealKeys.products,
    queryFn: async ({ signal }) => listItems(await api.get<Product[] | Page<Product>>("/api/products", { signal })),
    staleTime: 10 * 60_000,
  });
}

// --- deals -----------------------------------------------------------------------------------------------------

export function useDeals(filter: DealFilter, enabled = true) {
  return useQuery({
    queryKey: dealKeys.list(filter),
    queryFn: ({ signal }) => api.get<Page<Deal>>("/api/deals", { query: { ...filter }, signal }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Filters of GET /api/deals/board (`plan` may repeat). */
export interface BoardFilter {
  pipeline_id?: string;
  owner_user_id?: string;
  plan?: string | string[];
  q?: string;
}

export function useDealBoard(filter: BoardFilter, enabled = true) {
  return useQuery({
    queryKey: dealKeys.board(filter as Record<string, unknown>),
    queryFn: ({ signal }) => api.get<Board>("/api/deals/board", { query: { ...filter }, signal }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useForecast(filter: { months?: number; owner_user_id?: string; pipeline_id?: string }) {
  return useQuery({
    queryKey: dealKeys.forecast(filter),
    queryFn: ({ signal }) => api.get<Forecast>("/api/deals/forecast", { query: { ...filter }, signal }),
  });
}

export function useDeal(id: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: dealKeys.detail(id ?? ""),
    queryFn: ({ signal }) => api.get<Deal>(`/api/deals/${enc(id ?? "")}`, { signal }),
    enabled: enabled && Boolean(id),
  });
}

function useDealWrite<TVars, TOut>(fn: (v: TVars) => Promise<TOut>, silent = false) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    meta: { silent },
    onSuccess: () => invalidateCrm(qc, "deals", "companies", "today", "activities"),
  });
}

export const useCreateDeal = () => useDealWrite((body: DealCreate) => api.post<Deal>("/api/deals", body), true);
export const useUpdateDeal = () =>
  useDealWrite(({ id, ...body }: DealPatch & { id: string }) => api.patch<Deal>(`/api/deals/${enc(id)}`, body), true);
export const useDeleteDeal = () => useDealWrite((id: string) => api.delete<void>(`/api/deals/${enc(id)}`));
export const useMoveDeal = () =>
  useDealWrite(({ id, stage_id, lost_reason }: { id: string; stage_id: string; lost_reason?: string }) =>
    api.post<Deal>(`/api/deals/${enc(id)}/move`, { stage_id, lost_reason }),
  );
export const useWinDeal = () => useDealWrite((id: string) => api.post<Deal>(`/api/deals/${enc(id)}/won`));
export const useLoseDeal = () =>
  useDealWrite(({ id, lost_reason }: { id: string; lost_reason: string }) =>
    api.post<Deal>(`/api/deals/${enc(id)}/lost`, { lost_reason }),
  );
/** Same as useMoveDeal, for forms that show the API's message inline (no toast). */
export const useMoveDealSilent = () =>
  useDealWrite(
    ({ id, stage_id, lost_reason }: { id: string; stage_id: string; lost_reason?: string }) =>
      api.post<Deal>(`/api/deals/${enc(id)}/move`, { stage_id, lost_reason }),
    true,
  );

/**
 * Stage move with an optimistic update of the board query `boardFilter` (Kanban drag or «نقل إلى…»): the card
 * jumps to the new column at once and goes back when the API refuses (the query client toasts `message_ar`).
 * Without a board filter it is a plain move (deal page).
 */
export function useBoardMove(boardFilter: BoardFilter | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ deal, stage, lost_reason }: { deal: Deal; stage: Stage; lost_reason?: string }) =>
      api.post<Deal>(`/api/deals/${enc(deal.id)}/move`, { stage_id: stage.id, lost_reason }),
    onMutate: async ({ deal, stage }) => {
      if (!boardFilter) return { previous: undefined };
      const key = dealKeys.board(boardFilter as Record<string, unknown>);
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<Board>(key);
      if (previous) qc.setQueryData<Board>(key, moveInBoard(previous, deal.id, stage));
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (boardFilter && context?.previous) qc.setQueryData(dealKeys.board(boardFilter as Record<string, unknown>), context.previous);
    },
    onSettled: () => invalidateCrm(qc, "deals", "companies", "today", "activities"),
  });
}

// --- quotes ----------------------------------------------------------------------------------------------------

export function useQuotes(dealId: string | undefined) {
  return useQuery({
    queryKey: dealKeys.quotes(dealId ?? ""),
    queryFn: async ({ signal }) =>
      listItems(await api.get<Quote[] | Page<Quote>>("/api/quotes", { query: { deal_id: dealId }, signal })),
    enabled: Boolean(dealId),
  });
}

/** Quote HTML, fetched with the session cookie and shown in an iframe through `srcdoc`. */
export function useQuoteHtml(id: string | null, version: string) {
  return useQuery({
    queryKey: dealKeys.quoteHtml(id ?? "", version),
    queryFn: async ({ signal }) => {
      const res = await fetch(`/api/quotes/${enc(id ?? "")}/html`, { credentials: "include", signal });
      if (!res.ok) throw new Error(`quote html ${res.status}`);
      return res.text();
    },
    enabled: Boolean(id),
    staleTime: Infinity,
  });
}

function useQuoteWrite<TVars, TOut>(fn: (v: TVars) => Promise<TOut>, silent = false) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    meta: { silent },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["deals", "quotes"] });
      void qc.invalidateQueries({ queryKey: ["deals", "quote-html"] });
      void qc.invalidateQueries({ queryKey: ["attachments"] });
      void qc.invalidateQueries({ queryKey: ["activities"] });
    },
  });
}

export const useCreateQuote = () => useQuoteWrite((body: QuoteCreate) => api.post<Quote>("/api/quotes", body), true);
export const useUpdateQuote = () =>
  useQuoteWrite(({ id, ...body }: QuotePatch & { id: string }) => api.patch<Quote>(`/api/quotes/${enc(id)}`, body), true);
export const useQuoteStatus = () =>
  useQuoteWrite(({ id, status }: { id: string; status: QuoteStatus }) =>
    api.post<Quote>(`/api/quotes/${enc(id)}/status`, { status }),
  );
/** POST /api/quotes/{id}/pdf → the PDF attachment (503 `pdf_unavailable` without Chromium). */
export const useQuotePdf = () =>
  useQuoteWrite((id: string) => api.post<Attachment>(`/api/quotes/${enc(id)}/pdf`), true);
