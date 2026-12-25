// Custom field definitions (admin writes). Reads come from useCustomFields in shared-crm/api.ts; every write
// invalidates ["custom-fields"] so the record screens pick the change up.

import { useMutation, useQueryClient } from "@tanstack/react-query";

import type { CustomField, CustomFieldCreate, CustomFieldPatch, CustomFieldType } from "@/features/shared-crm/types";
import { api } from "@/lib/api/client";

const enc = encodeURIComponent;
const ROOT = ["custom-fields"] as const;

export const FIELD_TYPES: CustomFieldType[] = ["text", "number", "date", "select", "multiselect", "bool", "url"];
export const ENTITY_TYPES = ["company", "contact", "deal"] as const;
export const KEY_PATTERN = /^[a-z][a-z0-9_]{0,49}$/;

export const hasOptions = (type: string) => type === "select" || type === "multiselect";

export function useCreateCustomField() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CustomFieldCreate) => api.post<CustomField>("/api/custom-fields", body),
    meta: { silent: true },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ROOT }),
  });
}

export function useUpdateCustomField() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: CustomFieldPatch & { id: string }) =>
      api.patch<CustomField>(`/api/custom-fields/${enc(id)}`, body),
    meta: { silent: true },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ROOT }),
  });
}

export function useDeleteCustomField() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/custom-fields/${enc(id)}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ROOT }),
  });
}
