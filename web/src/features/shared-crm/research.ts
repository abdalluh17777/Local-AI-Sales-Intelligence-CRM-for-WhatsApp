import { researchText } from "@/features/shared-crm/format";
import type { Company } from "@/features/shared-crm/types";

const URL_RE = /https?:\/\/[^\s|،,]+/g;

/** Unique http(s) links found in the research fields, with the column they came from. */
export function researchSources(
  research: Record<string, unknown> | null | undefined,
): { label: string; url: string }[] {
  if (!research) return [];
  const seen = new Set<string>();
  const out: { label: string; url: string }[] = [];
  for (const [key, value] of Object.entries(research)) {
    if (typeof value !== "string") continue;
    for (const url of value.match(URL_RE) ?? []) {
      if (seen.has(url)) continue;
      seen.add(url);
      out.push({ label: key, url });
    }
  }
  return out;
}

/** Suggested sales action from the research (company header and grid). */
export function suggestedAction(company: Pick<Company, "research_json">): string | null {
  return researchText(company.research_json, "الإجراء البيعي المقترح", "الإجراء المقترح");
}

/** Last logged call / e-mail / meeting: `CompanyOut.last_contact_at`, else the operational
 *  research key `_last_contact_at`, else the key an API before migration 0003 wrote. */
export function lastContactAt(company: Pick<Company, "research_json"> & { last_contact_at?: string | null }): string | null {
  const r = company.research_json ?? {};
  for (const v of [company.last_contact_at, r._last_contact_at, r.last_contact_at]) if (typeof v === "string" && v) return v;
  return null;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
