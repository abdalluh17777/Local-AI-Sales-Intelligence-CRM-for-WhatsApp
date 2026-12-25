// Editor values of a memory document and the request bodies built from them.

import { tm } from "@/features/memory/i18n";
import type { PickedCompany } from "@/features/shared-wa/components/CompanyPicker";
import type { MemoryCreate, MemoryDoc, MemoryKind, MemoryPatch } from "@/features/shared-wa/types";

export interface DocValues {
  title: string;
  kind: string;
  company: PickedCompany | null;
  tags: string[];
  priority: number;
  source_url: string;
  verified_on: string;
  body_md: string;
}

export type DocErrors = Partial<Record<"title" | "body_md" | "company", string>>;

export const EMPTY_VALUES: DocValues = {
  title: "",
  kind: "product",
  company: null,
  tags: [],
  priority: 3,
  source_url: "",
  verified_on: "",
  body_md: "",
};

export function valuesOf(doc: MemoryDoc): DocValues {
  return {
    title: doc.title ?? "",
    kind: doc.kind,
    company: doc.company_id ? { id: doc.company_id, name: `#${doc.company_id}` } : null,
    tags: doc.tags ?? [],
    priority: doc.priority ?? 3,
    source_url: doc.source_url ?? "",
    verified_on: (doc.verified_on ?? "").slice(0, 10),
    body_md: doc.body_md ?? "",
  };
}

export function validate(v: DocValues, isNew: boolean): DocErrors {
  const errors: DocErrors = {};
  if (!v.title.trim()) errors.title = tm.required;
  if (!v.body_md.trim()) errors.body_md = tm.required;
  if (isNew && v.kind === "company_note" && !v.company) errors.company = tm.companyRequired;
  return errors;
}

export function createBody(v: DocValues): MemoryCreate {
  return {
    kind: v.kind as MemoryKind,
    title: v.title.trim(),
    body_md: v.body_md,
    tags: v.tags,
    priority: v.priority,
    company_id: v.kind === "company_note" ? (v.company?.id ?? null) : null,
    source_url: v.source_url.trim() || null,
    verified_on: v.verified_on || null,
  };
}

/** Only the fields that changed (a PATCH always creates a new version). */
export function patchBody(initial: DocValues, v: DocValues): MemoryPatch {
  const body: MemoryPatch = {};
  if (v.title.trim() !== initial.title.trim()) body.title = v.title.trim();
  if (v.body_md !== initial.body_md) body.body_md = v.body_md;
  if (v.tags.join("\u0000") !== initial.tags.join("\u0000")) body.tags = v.tags;
  if (v.priority !== initial.priority) body.priority = v.priority;
  if (v.source_url.trim() !== initial.source_url.trim()) body.source_url = v.source_url.trim() || null;
  if (v.verified_on !== initial.verified_on) body.verified_on = v.verified_on || null;
  return body;
}

export function isDirty(initial: DocValues, v: DocValues): boolean {
  return Object.keys(patchBody(initial, v)).length > 0 || v.kind !== initial.kind || v.company?.id !== initial.company?.id;
}
