// TanStack Query hooks of the sequences screens: sequences CRUD, enroll, enrollments (paged), stop, and the
// campaign options of the enroll dialog. GET /api/sequences is a bare array.

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type {
  Campaign,
  EnrollIn,
  EnrollOut,
  Enrollment,
  Page,
  Sequence,
  SequenceCreate,
  SequencePatch,
} from "@/features/shared-wa/types";
import { api, listItems } from "@/lib/api/client";

export interface EnrollmentParams {
  sequence_id: string;
  state: string | null;
  page: number;
  page_size: number;
}

export const sequenceKeys = {
  root: ["sequences"] as const,
  list: ["sequences", "list"] as const,
  detail: (id: string) => ["sequences", "detail", id] as const,
  enrollmentsRoot: ["enrollments"] as const,
  enrollments: (params: EnrollmentParams) => ["enrollments", params] as const,
  campaigns: ["campaigns", "options", "enroll"] as const,
};

const path = (id: string) => `/api/sequences/${encodeURIComponent(id)}`;

export function useSequences() {
  return useQuery({
    queryKey: sequenceKeys.list,
    queryFn: async ({ signal }) => listItems(await api.get<Sequence[] | Page<Sequence>>("/api/sequences", { signal })),
    meta: { silent: true },
  });
}

export function useSequence(id: string | undefined) {
  return useQuery({
    queryKey: sequenceKeys.detail(id ?? ""),
    queryFn: ({ signal }) => api.get<Sequence>(path(id ?? ""), { signal }),
    enabled: Boolean(id),
    meta: { silent: true },
  });
}

function useStore() {
  const qc = useQueryClient();
  return {
    put: (s: Sequence) => qc.setQueryData(sequenceKeys.detail(s.id), s),
    list: () => void qc.invalidateQueries({ queryKey: sequenceKeys.list }),
    detail: (id: string) => void qc.invalidateQueries({ queryKey: sequenceKeys.detail(id) }),
    enrollments: () => void qc.invalidateQueries({ queryKey: sequenceKeys.enrollmentsRoot }),
  };
}

export function useCreateSequence() {
  const store = useStore();
  return useMutation({
    mutationFn: (body: SequenceCreate) => api.post<Sequence>("/api/sequences", body),
    onSuccess: (s) => {
      store.put(s);
      store.list();
    },
    meta: { silent: true },
  });
}

export function useUpdateSequence() {
  const store = useStore();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: SequencePatch }) => api.patch<Sequence>(path(id), patch),
    onSuccess: (s) => {
      store.put(s);
      store.list();
    },
    meta: { silent: true },
  });
}

/** DELETE /api/sequences/{id} (409 sequence_in_use while enrollments are active). */
export function useDeleteSequence() {
  const store = useStore();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(path(id)),
    onSuccess: () => store.list(),
    meta: { silent: true },
  });
}

/** POST /api/sequences/{id}/enroll {company_ids} | {campaign_id, recipient_status} → {enrolled, skipped[]}. */
export function useEnroll(sequenceId: string) {
  const store = useStore();
  return useMutation({
    mutationFn: (body: EnrollIn) => api.post<EnrollOut>(`${path(sequenceId)}/enroll`, body),
    onSuccess: () => {
      store.enrollments();
      store.detail(sequenceId);
      store.list();
    },
    meta: { silent: true },
  });
}

export function useEnrollments(params: EnrollmentParams) {
  return useQuery({
    queryKey: sequenceKeys.enrollments(params),
    queryFn: ({ signal }) =>
      api.get<Page<Enrollment>>("/api/enrollments", {
        query: { sequence_id: params.sequence_id, state: params.state, page: params.page, page_size: params.page_size },
        signal,
      }),
    placeholderData: keepPreviousData,
    meta: { silent: true },
  });
}

/** POST /api/enrollments/{id}/stop → stopped_manual. */
export function useStopEnrollment() {
  const store = useStore();
  return useMutation({
    mutationFn: ({ id }: { id: string; sequenceId: string }) =>
      api.post<Enrollment>(`/api/enrollments/${encodeURIComponent(id)}/stop`),
    onSuccess: (_e, { sequenceId }) => {
      store.enrollments();
      store.detail(sequenceId);
      store.list();
    },
  });
}

/** Campaigns for the enroll dialog's «من حملة» tab (GET /api/campaigns?page_size=100). */
export function useCampaignOptions(enabled: boolean) {
  return useQuery({
    queryKey: sequenceKeys.campaigns,
    queryFn: async ({ signal }) =>
      listItems(await api.get<Page<Campaign> | Campaign[]>("/api/campaigns", { query: { page_size: 100 }, signal })),
    enabled,
    staleTime: 60_000,
    meta: { silent: true },
  });
}
