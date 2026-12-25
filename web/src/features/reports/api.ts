// TanStack Query hooks of the reports screen: one GET per report, `?format=csv` links for the same request.
// Answers are read defensively by model.ts (`read*`), so the hooks return the raw JSON.

import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { urlWith } from "@/features/shared-wa/api";
import { api, isApiError } from "@/lib/api/client";

export type ReportName = "overview" | "funnel" | "reply-heatmap" | "campaigns" | "templates" | "activity" | "pipeline" | "response-times";
export type ReportParams = Record<string, string | number | undefined>;

export const reportKeys = {
  all: ["reports"] as const,
  report: (name: ReportName, params: ReportParams) => ["reports", name, params] as const,
};

/** GET /api/reports/<name>?…; failures are shown by the card (404/5xx → «التقرير غير متاح بعد»), no retries on 4xx/5xx. */
export function useReport(name: ReportName, params: ReportParams) {
  return useQuery({
    queryKey: reportKeys.report(name, params),
    queryFn: ({ signal }) => api.get<unknown>(`/api/reports/${name}`, { query: params, signal }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: (count, error) => isApiError(error) && error.status === 0 && count < 2,
    meta: { silent: true },
  });
}

/** The same report as CSV (UTF-8 with BOM); the browser downloads it. */
export function reportCsvHref(name: ReportName, params: ReportParams): string {
  return urlWith(`/api/reports/${name}`, { ...params, format: "csv" });
}
