// Before/after comparison for audit entries.

export type DiffKind = "changed" | "added" | "removed" | "same";

export interface DiffRow {
  key: string;
  before: unknown;
  after: unknown;
  kind: DiffKind;
}

/** JSON with sorted object keys, so equal values compare equal whatever their key order. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

export function diffRows(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
): DiffRow[] {
  const b = before ?? {};
  const a = after ?? {};
  const keys = [...Object.keys(b), ...Object.keys(a).filter((k) => !(k in b))];
  return keys.map((key) => {
    const inB = key in b;
    const inA = key in a;
    let kind: DiffKind;
    if (inB && inA) kind = stable(b[key]) === stable(a[key]) ? "same" : "changed";
    else kind = inA ? "added" : "removed";
    return { key, before: b[key], after: a[key], kind };
  });
}

/** Value as pretty JSON for a `<pre dir="ltr">` cell. */
export function pretty(value: unknown): string {
  if (value === undefined) return "—";
  return JSON.stringify(value, null, 2) ?? "—";
}
