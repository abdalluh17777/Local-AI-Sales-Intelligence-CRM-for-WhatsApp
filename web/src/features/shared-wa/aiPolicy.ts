// The offer policy of AI texts, mirrored from api/app/ai/policy.py.
//   hard flags → the API never stores the text as a suggestion; a text that still carries one (an older row, or a
//                job output shown directly) gets no «استخدم» at all.
//   soft flags → shown with an Arabic chip; «استخدم» stays disabled until the operator opens «تعديل» and saves a
//                text that differs from the suggestion (it is then accepted as `edited`).
// Other flags (opt_out, ungrounded_entity…) describe the analysis and gate nothing.

const HARD = new Set(["placeholders_lost", "internal_leak", "unsupported_claim", "link", "empty"]);
const HARD_PREFIXES = ["forbidden:"];
const SOFT = new Set(["too_long", "uncited", "no_identity", "no_opt_out_hint", "not_arabic", "question"]);
const SOFT_PREFIXES = ["dialect:", "unsupported_number:"];

const list = (flags: readonly unknown[] | null | undefined): string[] => (flags ?? []).filter((f): f is string => typeof f === "string" && f.length > 0);

export function hardFlags(flags: readonly unknown[] | null | undefined): string[] {
  return list(flags).filter((f) => HARD.has(f) || HARD_PREFIXES.some((p) => f.startsWith(p)));
}

export function softFlags(flags: readonly unknown[] | null | undefined): string[] {
  return list(flags).filter((f) => SOFT.has(f) || SOFT_PREFIXES.some((p) => f.startsWith(p)));
}

/** False when a hard flag is present: the text is never offered. */
export function offerable(flags: readonly unknown[] | null | undefined): boolean {
  return hardFlags(flags).length === 0;
}

/** True when a soft flag is present: «استخدم» waits for an edited text. */
export function needsEdit(flags: readonly unknown[] | null | undefined): boolean {
  return softFlags(flags).length > 0;
}

/** The edited text differs from the suggestion (whitespace at the ends ignored), as the API checks it. */
export function isEdited(original: string | null | undefined, text: string | null | undefined): boolean {
  return (text ?? "").trim() !== (original ?? "").trim();
}
