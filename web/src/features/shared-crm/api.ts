// Query keys and hooks shared by the CRM screens: users (for owner/assignee pickers), tags, saved views,
// custom field definitions, timeline (activities), attachments, audit, conversations per company, search.
// Domain hooks live in features/<domain>/api.ts; every one of them calls the API through `api.*` only.

import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import { useCurrentUser } from "@/features/auth/api";
import type {
  Activity,
  ActivityCreate,
  ActivityCreated,
  Attachment,
  AuditEntry,
  Conversation,
  CustomField,
  EntityType,
  Page,
  SavedView,
  SearchResults,
  Tag,
  UserBrief,
  ViewCreate,
  ViewPatch,
} from "@/features/shared-crm/types";
import { api, ApiError, isApiError, listItems, notifyUnauthorized } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";

export const crmKeys = {
  userOptions: ["users", "options"] as const,
  tags: ["tags"] as const,
  views: (entity: string) => ["views", entity] as const,
  customFields: (entity?: string) => ["custom-fields", entity ?? "all"] as const,
  activities: (filter: Record<string, unknown>) => ["activities", filter] as const,
  attachments: (entityType: string, entityId: string) => ["attachments", entityType, entityId] as const,
  audit: (filter: Record<string, unknown>) => ["audit", filter] as const,
  conversations: (filter: Record<string, unknown>) => ["conversations", "crm", filter] as const,
  search: (kind: string, q: string) => ["search", "picker", kind, q] as const,
};

/** Status codes that mean "this optional feature is not there" (not built yet, gateway/AI down). */
export function isUnavailable(err: unknown): boolean {
  return isApiError(err) && (err.status === 404 || err.status === 405 || err.status === 501 || err.status === 503);
}

/** Invalidates everything a CRM write may change (lists, detail pages, Today). Cheap: only active queries refetch. */
export function invalidateCrm(qc: QueryClient, ...roots: string[]) {
  const all = roots.length ? roots : ["companies", "contacts", "deals", "tasks", "today", "activities"];
  for (const r of all) void qc.invalidateQueries({ queryKey: [r] });
}

// --- users ---------------------------------------------------------------------------------------------------

/**
 * Users for owner/assignee pickers. GET /api/users is admin-only; operators get just themselves (403 → [me]).
 */
export function useUserOptions() {
  const me = useCurrentUser();
  return useQuery({
    queryKey: crmKeys.userOptions,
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

/** id → name lookup for owners/assignees shown in grids. */
export function useUserNames(): (id: string | null | undefined) => string | null {
  const users = useUserOptions();
  const map = new Map((users.data ?? []).map((u) => [u.id, u.name]));
  return (id) => (id ? (map.get(id) ?? null) : null);
}

export function useIsAdmin(): boolean {
  return useCurrentUser()?.role === "admin";
}

// --- tags ------------------------------------------------------------------------------------------------------

export function useTags() {
  return useQuery({
    queryKey: crmKeys.tags,
    queryFn: async ({ signal }) =>
      listItems(await api.get<Page<Tag>>("/api/tags", { query: { page_size: 200, sort: "name" }, signal })),
    staleTime: 60_000,
  });
}

export function useCreateTag() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; color?: string | null }) => api.post<Tag>("/api/tags", body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: crmKeys.tags }),
  });
}

export function useUpdateTag() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; name?: string; color?: string | null }) =>
      api.patch<Tag>(`/api/tags/${encodeURIComponent(id)}`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: crmKeys.tags });
      invalidateCrm(qc, "companies", "contacts");
    },
  });
}

export function useDeleteTag() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/tags/${encodeURIComponent(id)}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: crmKeys.tags });
      invalidateCrm(qc, "companies", "contacts");
    },
  });
}

/** POST /api/tags/assign or /unassign for one or more records. */
export function useAssignTags() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      entity_type,
      entity_ids,
      tag_ids,
      remove,
    }: {
      entity_type: EntityType;
      entity_ids: string[];
      tag_ids: string[];
      remove?: boolean;
    }) => api.post<unknown>(remove ? "/api/tags/unassign" : "/api/tags/assign", { entity_type, entity_ids, tag_ids }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: crmKeys.tags });
      invalidateCrm(qc, "companies", "contacts");
    },
  });
}

// --- saved views ---------------------------------------------------------------------------------------------

export function useViews(entity: string) {
  return useQuery({
    queryKey: crmKeys.views(entity),
    queryFn: async ({ signal }) =>
      listItems(
        await api.get<Page<SavedView>>("/api/views", { query: { entity_type: entity, page_size: 200 }, signal }),
      ),
  });
}

export function useSaveView(entity: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: (ViewCreate | ViewPatch) & { id?: string }) =>
      id ? api.patch<SavedView>(`/api/views/${encodeURIComponent(id)}`, body) : api.post<SavedView>("/api/views", body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: crmKeys.views(entity) }),
  });
}

export function useDeleteView(entity: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/views/${encodeURIComponent(id)}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: crmKeys.views(entity) }),
  });
}

// --- custom fields -------------------------------------------------------------------------------------------

export function useCustomFields(entity?: EntityType) {
  return useQuery({
    queryKey: crmKeys.customFields(entity),
    queryFn: async ({ signal }) =>
      listItems(
        await api.get<Page<CustomField>>("/api/custom-fields", {
          query: { entity_type: entity, page_size: 200, sort: "order" },
          signal,
        }),
      ),
    staleTime: 60_000,
  });
}

// --- timeline ------------------------------------------------------------------------------------------------

export interface ActivityFilter {
  company_id?: string;
  contact_id?: string;
  deal_id?: string;
  kind?: string[];
}

/** Activities newest first, 20 per page, with "تحميل المزيد". */
export function useActivities(filter: ActivityFilter, enabled = true) {
  return useInfiniteQuery({
    queryKey: crmKeys.activities(filter as Record<string, unknown>),
    queryFn: ({ pageParam, signal }) =>
      api.get<Page<Activity>>("/api/activities", {
        query: { ...filter, page: pageParam, page_size: 20, sort: "-occurred_at" },
        signal,
      }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.page_size < last.total ? last.page + 1 : undefined),
    enabled,
  });
}

export function useLogActivity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ActivityCreate) => api.post<ActivityCreated>("/api/activities", body),
    meta: { silent: true },
    onSuccess: () => invalidateCrm(qc, "activities", "tasks", "today", "companies"),
  });
}

// --- attachments ---------------------------------------------------------------------------------------------

export function useAttachments(entityType: EntityType, entityId: string | undefined) {
  return useQuery({
    queryKey: crmKeys.attachments(entityType, entityId ?? ""),
    queryFn: async ({ signal }) =>
      listItems(
        await api.get<Attachment[] | Page<Attachment>>("/api/attachments", {
          query: { entity_type: entityType, entity_id: entityId },
          signal,
        }),
      ),
    enabled: Boolean(entityId),
  });
}

/** Multipart upload with progress (XMLHttpRequest: fetch has no upload progress). Errors are ApiError. */
export function uploadAttachment(
  entityType: EntityType,
  entityId: string,
  file: File,
  onProgress?: (pct: number) => void,
): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("entity_type", entityType);
    form.append("entity_id", entityId);
    form.append("file", file, file.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/attachments");
    xhr.withCredentials = true;
    xhr.setRequestHeader("Accept", "application/json");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onerror = () =>
      reject(new ApiError({ status: 0, code: "network_error", message_ar: ar.errors.network, detail: null }));
    xhr.onload = () => {
      let body: unknown;
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        body = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body as Attachment);
        return;
      }
      if (xhr.status === 401) notifyUnauthorized();
      const e = (body as { error?: { code?: string; message_ar?: string; detail?: unknown } } | null)?.error;
      reject(
        new ApiError({
          status: xhr.status,
          code: e?.code ?? "http_error",
          message_ar: e?.message_ar ?? ar.errors.unknown,
          detail: e?.detail,
        }),
      );
    };
    xhr.send(form);
  });
}

export function useDeleteAttachment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (att: Attachment) => api.delete<void>(`/api/attachments/${encodeURIComponent(att.id)}`),
    onSuccess: (_r, att) => {
      void qc.invalidateQueries({ queryKey: crmKeys.attachments(att.entity_type, att.entity_id) });
      void qc.invalidateQueries({ queryKey: ["activities"] });
    },
  });
}

export const attachmentDownloadUrl = (att: Attachment) =>
  att.download_url || `/api/attachments/${encodeURIComponent(att.id)}/download`;

// --- audit ---------------------------------------------------------------------------------------------------

export interface AuditFilter {
  entity_type?: string;
  entity_id?: string;
  actor_user_id?: string;
  action?: string;
  page?: number;
  limit?: number;
}

export function useAudit(filter: AuditFilter, enabled = true) {
  return useQuery({
    queryKey: crmKeys.audit(filter as Record<string, unknown>),
    queryFn: ({ signal }) => api.get<Page<AuditEntry>>("/api/audit", { query: { ...filter }, signal }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

// --- conversations (owned by the WhatsApp package; tolerated when missing) -----------------------------------

/** `null` when the endpoint is not available (404/503). */
export function useCompanyConversations(filter: { company_id?: string; contact_id?: string }, enabled = true) {
  return useQuery({
    queryKey: crmKeys.conversations(filter),
    queryFn: async ({ signal }) => {
      try {
        return listItems(
          await api.get<Page<Conversation>>("/api/conversations", {
            query: { ...filter, page_size: 50, sort: "-last_activity_at" },
            signal,
          }),
        );
      } catch (err) {
        if (isUnavailable(err) || (isApiError(err) && err.status === 422)) return null;
        throw err;
      }
    },
    enabled,
    meta: { silent: true },
  });
}

// --- search (pickers) ----------------------------------------------------------------------------------------

export function usePickerSearch(kind: "companies" | "contacts", q: string, enabled = true) {
  const term = q.trim();
  return useQuery({
    queryKey: crmKeys.search(kind, term),
    queryFn: async ({ signal }) =>
      (await api.get<SearchResults>("/api/search", { query: { q: term, kinds: kind, limit: 20 }, signal })) ?? {},
    enabled: enabled && term.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    meta: { silent: true },
  });
}
