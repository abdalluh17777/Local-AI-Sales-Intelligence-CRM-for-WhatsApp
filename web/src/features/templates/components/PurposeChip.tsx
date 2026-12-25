import { labelOf, wa } from "@/features/shared-wa/i18n";
import { cn } from "@/lib/utils";

/** Template purpose as a neutral chip (purpose is a category, not a status: no semantic colour). */
export function PurposeChip({ purpose, className }: { purpose: string | null | undefined; className?: string }) {
  if (!purpose) return <span className="text-faint">—</span>;
  return (
    <span
      data-purpose={purpose}
      className={cn("inline-flex items-center rounded-sm border bg-surface-2 px-2 py-0.5 text-meta font-medium text-foreground", className)}
    >
      {labelOf(wa.purpose, purpose)}
    </span>
  );
}
