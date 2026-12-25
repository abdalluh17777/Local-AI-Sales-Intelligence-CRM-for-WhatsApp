import { crm } from "@/features/shared-crm/i18n";
import { cn } from "@/lib/utils";

const DOT: Record<string, string> = {
  lead: "bg-faint",
  contacted: "bg-warn",
  qualified: "bg-info",
  opportunity: "bg-info",
  customer: "bg-ok",
  lost: "bg-bad",
  excluded: "bg-faint",
};

/** Lifecycle stage as a neutral chip with a coloured dot and the Arabic label (never colour alone). */
export function LifecycleChip({ stage, className }: { stage: string | null | undefined; className?: string }) {
  if (!stage) return <span className="text-faint">—</span>;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-sm bg-surface-2 px-2 py-0.5 text-meta whitespace-nowrap",
        className,
      )}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", DOT[stage] ?? "bg-faint")} />
      {crm.lifecycle[stage] ?? stage}
    </span>
  );
}
