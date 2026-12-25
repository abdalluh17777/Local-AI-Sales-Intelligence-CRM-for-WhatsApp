import type { ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { ar } from "@/lib/i18n/ar";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

interface KpiTileProps {
  label: string;
  /** Already formatted (Western digits). */
  value?: ReactNode;
  /** Muted line under the value, e.g. "+3 عن أمس". */
  delta?: ReactNode;
  loading?: boolean;
  /** The source does not exist yet (endpoint 404) or the number is unknown. */
  unavailable?: boolean;
  className?: string;
}

/** KPI tile: label 13 px, value 28 px tabular, delta muted (DESIGN.md 4). */
export function KpiTile({ label, value, delta, loading, unavailable, className }: KpiTileProps) {
  const showSkeleton = useDelayedFlag(Boolean(loading));
  return (
    <div
      role="group"
      aria-label={label}
      aria-busy={loading || undefined}
      className={cn("flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4", className)}
    >
      <span className="truncate text-[13px] text-muted-foreground">{label}</span>
      <div className="flex h-9 items-center">
        {loading ? (
          showSkeleton ? <Skeleton className="h-7 w-16" /> : null
        ) : unavailable ? (
          <span className="text-sm text-faint">{ar.common.notAvailableYet}</span>
        ) : (
          <span className="text-kpi font-semibold text-foreground tabular" dir="ltr">
            {value}
          </span>
        )}
      </div>
      <span className="min-h-5 text-meta text-muted-foreground">{!loading && !unavailable ? delta : null}</span>
    </div>
  );
}
