// Non-component helpers of the sequences screens: the builder's step drafts, validation and payloads.

import type { Sequence, SequenceCreate } from "@/features/shared-wa/types";

export type Relative = "send" | "read";

export interface DraftStep {
  /** Stable client key (dnd-kit id and React key). */
  key: string;
  delay_days: string;
  relative_to: Relative;
  template_id: string | null;
  /** Name shown when the template is no longer among the active options. */
  template_name?: string | null;
}

export interface SequenceDraft {
  name: string;
  description: string;
  is_active: boolean;
  steps: DraftStep[];
}

let counter = 0;
export function newStepKey(): string {
  counter += 1;
  return `step-${counter}`;
}

export function newStep(): DraftStep {
  return { key: newStepKey(), delay_days: "3", relative_to: "send", template_id: null };
}

export function draftOf(seq: Sequence | null): SequenceDraft {
  if (!seq) return { name: "", description: "", is_active: true, steps: [] };
  return {
    name: seq.name,
    description: seq.description ?? "",
    is_active: seq.is_active,
    steps: [...seq.steps]
      .sort((a, b) => a.step_order - b.step_order)
      .map((s) => ({
        key: newStepKey(),
        delay_days: String(s.delay_days),
        relative_to: s.relative_to === "read" ? "read" : "send",
        template_id: s.template_id,
        template_name: s.template_name,
      })),
  };
}

/** Comparable form of a draft (keys and display names left out). */
export function draftSignature(d: SequenceDraft): string {
  return JSON.stringify([
    d.name,
    d.description,
    d.is_active,
    d.steps.map((s) => [s.delay_days, s.relative_to, s.template_id]),
  ]);
}

export function parseDelay(raw: string): number | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export interface StepProblems {
  delay?: boolean;
  template?: boolean;
}

export function stepProblems(steps: DraftStep[]): Record<string, StepProblems> {
  const out: Record<string, StepProblems> = {};
  for (const s of steps) {
    const p: StepProblems = {};
    if (parseDelay(s.delay_days) === null) p.delay = true;
    if (!s.template_id) p.template = true;
    if (p.delay || p.template) out[s.key] = p;
  }
  return out;
}

export function toPayload(d: SequenceDraft): SequenceCreate {
  const steps: NonNullable<SequenceCreate["steps"]> = d.steps.map((s) => ({
    delay_days: parseDelay(s.delay_days) ?? 0,
    relative_to: s.relative_to,
    template_id: s.template_id ?? "",
  }));
  return { name: d.name.trim(), description: d.description.trim() || null, is_active: d.is_active, steps };
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined) return list;
  next.splice(to, 0, item);
  return next;
}

/** Enrollment states in display order (for counts and the filter). */
export const ENROLLMENT_STATES = ["active", "paused", "stopped_reply", "completed", "stopped_manual"];

/** One skipped company of POST /api/sequences/{id}/enroll. */
export interface SkipItem {
  company_id?: string | null;
  company_name?: string | null;
  reason?: string | null;
  message_ar?: string | null;
}

export function skipItems(raw: unknown): SkipItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is SkipItem => Boolean(x) && typeof x === "object");
}
