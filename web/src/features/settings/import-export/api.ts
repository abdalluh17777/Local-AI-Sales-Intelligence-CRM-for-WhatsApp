// Import wizard (upload → preview → commit), import history and export links.

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { invalidateCrm } from "@/features/shared-crm/api";
import { toQueryString } from "@/features/shared-crm/format";
import type {
  ImportAnalysis,
  ImportCommit,
  ImportCommitRequest,
  ImportPreview,
  ImportPreviewRequest,
  ImportRecord,
  Page,
} from "@/features/shared-crm/types";
import { api } from "@/lib/api/client";

const enc = encodeURIComponent;

export const importKeys = {
  all: ["imports"] as const,
  list: (page: number, size: number) => ["imports", "list", page, size] as const,
};

/** Multipart POST /api/imports/upload (field `file`); the answer is the workbook analysis. */
export function useUploadImport() {
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file, file.name);
      return api.post<ImportAnalysis>("/api/imports/upload", form);
    },
    meta: { silent: true },
  });
}

export function usePreviewImport() {
  return useMutation({
    mutationFn: ({ id, ...body }: ImportPreviewRequest & { id: string }) =>
      api.post<ImportPreview>(`/api/imports/${enc(id)}/preview`, body),
    meta: { silent: true },
  });
}

export function useCommitImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: ImportCommitRequest & { id: string }) =>
      api.post<ImportCommit>(`/api/imports/${enc(id)}/commit`, body),
    meta: { silent: true },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: importKeys.all });
      void qc.invalidateQueries({ queryKey: ["tags"] });
      invalidateCrm(qc, "companies", "contacts", "today", "activities");
    },
  });
}

export function useImports(page: number, pageSize: number) {
  return useQuery({
    queryKey: importKeys.list(page, pageSize),
    queryFn: ({ signal }) =>
      api.get<Page<ImportRecord>>("/api/imports", { query: { page, page_size: pageSize, sort: "-created_at" }, signal }),
    placeholderData: keepPreviousData,
  });
}

export function exportUrl(file: "companies.xlsx" | "companies.csv" | "contacts.xlsx", research = false): string {
  return `/api/exports/${file}${toQueryString({ research: research ? 1 : null })}`;
}
