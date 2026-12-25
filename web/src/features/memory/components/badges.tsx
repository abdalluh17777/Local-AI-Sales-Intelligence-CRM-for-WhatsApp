import { CalendarCheck, CalendarX, TriangleAlert } from "lucide-react";

import { StatusChip } from "@/components/StatusDot";
import { tm } from "@/features/memory/i18n";
import { needsReverify } from "@/features/memory/model";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

/** "تحقق <date>" badge, an amber «يحتاج إعادة تحقق» chip (icon + label) after 30 days. */
export function VerifiedBadge({ verifiedOn, now, className }: { verifiedOn: string | null | undefined; now: number; className?: string }) {
  if (!verifiedOn) return <StatusChip tone="neutral" icon={CalendarX} label={tm.notVerified} className={className} />;
  const date = formatDate(verifiedOn);
  if (needsReverify(verifiedOn, now)) {
    return (
      <span title={tm.verifiedOn(date)} data-testid="reverify-chip" className="inline-flex">
        <StatusChip tone="warn" icon={TriangleAlert} label={tm.needsReverify} className={className} />
        <span className="sr-only"> — {tm.verifiedOn(date)}</span>
      </span>
    );
  }
  return <StatusChip tone="neutral" icon={CalendarCheck} label={tm.verifiedOn(date)} className={className} />;
}

/** Priority 1–5 as a small neutral badge (1 = always read). */
export function PriorityBadge({ priority, className }: { priority: number | null | undefined; className?: string }) {
  const p = priority ?? 3;
  return (
    <span
      data-priority={p}
      className={cn(
        "inline-flex shrink-0 items-center rounded-sm border px-1.5 py-0.5 text-meta leading-4 font-medium tabular",
        p === 1 ? "border-brand/30 bg-brand-soft text-brand" : "bg-surface-2 text-muted-foreground",
        className,
      )}
    >
      {tm.priority(p)}
    </span>
  );
}
