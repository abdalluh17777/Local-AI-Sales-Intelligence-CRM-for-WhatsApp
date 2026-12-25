// TanStack Query hooks of the templates screens (GET/POST/PATCH/DELETE /api/templates, validate, preview,
// variants, AI template variants). Lists, details and picker options live under the "templates" root; validation
// and preview results under "template-tools" so saving does not re-run them.

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type {
  AiResult,
  Page,
  PreviewIn,
  PreviewOut,
  Template,
  TemplateCreate,
  TemplatePatch,
  ValidateOut,
  Variant,
  VariantCreate,
  VariantPatch,
} from "@/features/shared-wa/types";
import { api, isApiError } from "@/lib/api/client";

export interface TemplateListParams {
  purpose?: string | null;
  is_active?: boolean | null;
  q?: string;
  page: number;
  page_size: number;
}

export const templateKeys = {
  root: ["templates"] as const,
  list: (params: TemplateListParams) => ["templates", "list", params] as const,
  detail: (id: string) => ["templates", "detail", id] as const,
  validate: (body: string) => ["template-tools", "validate", body] as const,
  preview: (id: string, params: PreviewIn) => ["template-tools", "preview", id, params] as const,
  previewRoot: ["template-tools", "preview"] as const,
};

const path = (id: string) => `/api/templates/${encodeURIComponent(id)}`;

export function useTemplates(params: TemplateListParams) {
  return useQuery({
    queryKey: templateKeys.list(params),
    queryFn: ({ signal }) =>
      api.get<Page<Template>>("/api/templates", {
        query: {
          purpose: params.purpose ?? undefined,
          is_active: params.is_active ?? undefined,
          q: params.q || undefined,
          page: params.page,
          page_size: params.page_size,
        },
        signal,
      }),
    placeholderData: keepPreviousData,
    meta: { silent: true },
  });
}

export function useTemplate(id: string | undefined) {
  return useQuery({
    queryKey: templateKeys.detail(id ?? ""),
    queryFn: ({ signal }) => api.get<Template>(path(id ?? ""), { signal }),
    enabled: Boolean(id),
    meta: { silent: true },
  });
}

function useStore() {
  const qc = useQueryClient();
  return {
    put: (t: Template) => qc.setQueryData(templateKeys.detail(t.id), t),
    lists: () => void qc.invalidateQueries({ queryKey: templateKeys.root, predicate: (q) => q.queryKey[1] !== "detail" }),
    detail: (id: string) => void qc.invalidateQueries({ queryKey: templateKeys.detail(id) }),
    previews: () => void qc.invalidateQueries({ queryKey: templateKeys.previewRoot }),
    drop: (id: string) => qc.removeQueries({ queryKey: templateKeys.detail(id) }),
  };
}

/** POST /api/templates (422 invalid_template carries `detail.errors`; the editor shows them). */
export function useCreateTemplate() {
  const store = useStore();
  return useMutation({
    mutationFn: (body: TemplateCreate) => api.post<Template>("/api/templates", body),
    onSuccess: (t) => {
      store.put(t);
      store.lists();
    },
    meta: { silent: true },
  });
}

/** PATCH /api/templates/{id}. `silent` when the screen shows the error itself (the editor); the list toasts. */
export function useUpdateTemplate({ silent = false }: { silent?: boolean } = {}) {
  const store = useStore();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: TemplatePatch }) => api.patch<Template>(path(id), patch),
    onSuccess: (t) => {
      store.put(t);
      store.lists();
      store.previews();
    },
    meta: { silent },
  });
}

/**
 * Archive instead of delete (a template used by sent messages cannot be deleted): DELETE ?archive=1 where the API
 * supports it, else PATCH is_active=false (same effect for the pickers: archived templates are inactive).
 */
export function useArchiveTemplate() {
  const store = useStore();
  return useMutation({
    mutationFn: async (id: string) => {
      try {
        await api.delete<unknown>(path(id), { query: { archive: 1 } });
      } catch (err) {
        if (!isApiError(err) || ![404, 405, 409, 422].includes(err.status) || err.code === "not_found") throw err;
        await api.patch<Template>(path(id), { is_active: false });
      }
    },
    onSuccess: (_res, id) => {
      store.drop(id);
      store.lists();
    },
    meta: { silent: true },
  });
}

/** DELETE /api/templates/{id} (409 template_in_use when a campaign or sequence uses it). */
export function useDeleteTemplate() {
  const store = useStore();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(path(id)),
    onSuccess: (_res, id) => {
      store.drop(id);
      store.lists();
    },
    meta: { silent: true },
  });
}

/** POST /api/templates/validate {body} → errors, placeholders, variables, has_link. Pass a debounced body. */
export function useValidateTemplate(body: string) {
  return useQuery({
    queryKey: templateKeys.validate(body),
    queryFn: ({ signal }) => api.post<ValidateOut>("/api/templates/validate", { body }, { signal }),
    enabled: body.trim().length > 0,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
    retry: false,
    meta: { silent: true },
  });
}

/** POST /api/templates/{id}/preview on a real company (`params` null = nothing chosen yet). */
export function useTemplatePreview(id: string, params: PreviewIn | null) {
  return useQuery({
    queryKey: templateKeys.preview(id, params ?? { company_id: "" }),
    queryFn: ({ signal }) => api.post<PreviewOut>(`${path(id)}/preview`, params, { signal }),
    enabled: Boolean(params?.company_id),
    placeholderData: keepPreviousData,
    staleTime: 0,
    retry: false,
    meta: { silent: true },
  });
}

// --- variants ------------------------------------------------------------------------------------------------

export function useAddVariant() {
  const store = useStore();
  return useMutation({
    mutationFn: ({ templateId, body }: { templateId: string; body: VariantCreate }) =>
      api.post<Variant>(`${path(templateId)}/variants`, body),
    onSuccess: (_v, { templateId }) => {
      store.detail(templateId);
      store.lists();
    },
  });
}

export function useUpdateVariant() {
  const store = useStore();
  return useMutation({
    mutationFn: ({ templateId, variantId, patch }: { templateId: string; variantId: string; patch: VariantPatch }) =>
      api.patch<Variant>(`${path(templateId)}/variants/${encodeURIComponent(variantId)}`, patch),
    onSuccess: (_v, { templateId }) => {
      store.detail(templateId);
      store.previews();
    },
  });
}

export function useDeleteVariant() {
  const store = useStore();
  return useMutation({
    mutationFn: ({ templateId, variantId }: { templateId: string; variantId: string }) =>
      api.delete<void>(`${path(templateId)}/variants/${encodeURIComponent(variantId)}`),
    onSuccess: (_v, { templateId }) => {
      store.detail(templateId);
      store.lists();
    },
  });
}

// --- AI ------------------------------------------------------------------------------------------------------

export interface TemplateVariantsBody {
  template_id?: string | null;
  body?: string | null;
  purpose?: string | null;
}

/** POST /api/ai/template-variants → output.variants [{label, body, note, lost_placeholders, flags}]. */
export function useGenerateVariants() {
  return useMutation({
    mutationFn: (body: TemplateVariantsBody) => api.post<AiResult>("/api/ai/template-variants", body),
    meta: { silent: true },
  });
}
