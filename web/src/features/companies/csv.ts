import { companiesText } from "@/features/companies/i18n";
import { crm } from "@/features/shared-crm/i18n";
import type { Company } from "@/features/shared-crm/types";

function cell(v: unknown): string {
  const s =
    v === null || v === undefined
      ? ""
      : typeof v === "string"
        ? v
        : typeof v === "number" || typeof v === "boolean"
          ? String(v)
          : JSON.stringify(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * CSV of the selected companies (the export endpoint has no id filter, so selected rows are exported from what
 * the grid already loaded). UTF-8 with BOM so Excel opens Arabic correctly.
 */
export function downloadCompaniesCsv(companies: Company[], fileName = "companies-selected.csv") {
  const c = companiesText.columns;
  const header = ["id", c.name, c.city, c.class, c.score, c.stage, c.tags, "website", "phone", "email"];
  const rows = companies.map((co) => [
    co.id,
    co.name,
    co.city,
    co.audit_class,
    co.fit_score,
    co.lifecycle_stage ? (crm.lifecycle[co.lifecycle_stage] ?? co.lifecycle_stage) : "",
    (co.tags ?? []).map((t) => t.name).join("، "),
    co.website,
    co.general_phone,
    co.general_email,
  ]);
  const text = "﻿" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
