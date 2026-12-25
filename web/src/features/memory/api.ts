// TanStack Query hooks of the memory screen: documents (list, detail with versions, create, new version, deactivate),
// the knowledge reload (admin), the «اسأل الذاكرة» box and the bundle preview.

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { AiResult, Bundle, MemoryCreate, MemoryDetail, MemoryDoc, MemoryList, MemoryPatch, ReloadOut } from "@/features/shared-wa/types";
import { api, listItems } from "@/lib/api/client";

export const memoryKeys = {
  all: ["memory"] as const,
  list: (params: { kind: string | null; q: string }) => ["memory", "list", params] as const,
  doc: (id: string) => ["memory", "doc", id] as const,
  bundle: (params: BundleParams) => ["memory", "bundle", params] as const,
};

/** GET /api/memory?kind=&q= → {items, total} (newest version per document, active only). */
export function useMemoryList(params: { kind: string | null; q: string }) {
  return useQuery({
    queryKey: memoryKeys.list(params),
    queryFn: async ({ signal }) => {
      const data = await api.get<MemoryList | MemoryDoc[]>("/api/memory", {
        query: { kind: params.kind ?? undefined, q: params.q.trim() || undefined },
        signal,
      });
      return listItems<MemoryDoc>(data);
    },
    placeholderData: keepPreviousData,
    meta: { silent: true },
  });
}

/** GET /api/memory/{id} with `versions`. */
export function useMemoryDoc(id: string | null) {
  return useQuery({
    queryKey: memoryKeys.doc(id ?? ""),
    queryFn: ({ signal }) => api.get<MemoryDetail>(`/api/memory/${encodeURIComponent(id ?? "")}`, { signal }),
    enabled: Boolean(id),
    meta: { silent: true },
  });
}

function useInvalidateMemory() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: memoryKeys.all });
}

export function useCreateMemory() {
  const invalidate = useInvalidateMemory();
  return useMutation({
    mutationFn: (body: MemoryCreate) => api.post<MemoryDoc>("/api/memory", body),
    onSuccess: () => invalidate(),
    meta: { silent: true },
  });
}

/** PATCH /api/memory/{id} = a new version (patching an old version restores it as the newest). */
export function useUpdateMemory() {
  const invalidate = useInvalidateMemory();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: MemoryPatch }) => api.patch<MemoryDoc>(`/api/memory/${encodeURIComponent(id)}`, body),
    onSuccess: () => invalidate(),
    meta: { silent: true },
  });
}

/** DELETE /api/memory/{id}: every version becomes inactive. */
export function useDeleteMemory() {
  const invalidate = useInvalidateMemory();
  return useMutation({
    mutationFn: (id: string) => api.delete<MemoryDoc>(`/api/memory/${encodeURIComponent(id)}`),
    onSuccess: () => invalidate(),
  });
}

/** POST /api/memory/reload (admin). */
export function useReloadMemory() {
  const invalidate = useInvalidateMemory();
  return useMutation({
    mutationFn: () => api.post<ReloadOut>("/api/memory/reload"),
    onSuccess: () => invalidate(),
  });
}

/** POST /api/memory/ask {question, company_id} → objection_answer result. Errors are shown in the box. */
export function useAskMemory() {
  return useMutation({
    mutationFn: (body: { question: string; company_id: string | null }) => api.post<AiResult>("/api/memory/ask", body),
    meta: { silent: true },
  });
}

export interface BundleParams {
  job: string;
  company_id: string | null;
  question: string;
}

/** GET /api/memory/bundle?job=&company_id=&question= (only once the form was submitted: `params` not null). */
export function useMemoryBundle(params: BundleParams | null) {
  return useQuery({
    queryKey: memoryKeys.bundle(params ?? { job: "", company_id: null, question: "" }),
    queryFn: ({ signal }) =>
      api.get<Bundle>("/api/memory/bundle", {
        query: { job: params?.job, company_id: params?.company_id, question: params?.question.trim() || undefined },
        signal,
      }),
    enabled: params !== null,
    staleTime: 0,
    meta: { silent: true },
  });
}
