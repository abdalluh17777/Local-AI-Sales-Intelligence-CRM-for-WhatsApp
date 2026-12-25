// Small display pieces of the deals screens: status chips (icon + label, never colour alone), plan chip, stage
// chip and the owner's initials avatar.

import {
  CircleCheck,
  CircleDot,
  CircleX,
  Clock,
  FileText,
  Layers,
  Send,
  Trophy,
  type LucideIcon,
} from "lucide-react";

import { StatusChip } from "@/components/StatusDot";
import { DEAL_STATUS_TONE, QUOTE_STATUS_TONE } from "@/features/deals/helpers";
import { dl } from "@/features/deals/i18n";
import { crm } from "@/features/shared-crm/i18n";
import { initials } from "@/lib/text";
import { cn } from "@/lib/utils";

const DEAL_ICON: Record<string, LucideIcon> = { open: CircleDot, won: Trophy, lost: CircleX };
const QUOTE_ICON: Record<string, LucideIcon> = {
  draft: FileText,
  sent: Send,
  accepted: CircleCheck,
  rejected: CircleX,
  expired: Clock,
};

export function DealStatusChip({ status, className }: { status: string; className?: string }) {
  return (
    <StatusChip
      tone={DEAL_STATUS_TONE[status] ?? "neutral"}
      icon={DEAL_ICON[status]}
      label={crm.dealStatus[status] ?? status}
      className={className}
    />
  );
}

export function QuoteStatusChip({ status, className }: { status: string; className?: string }) {
  return (
    <StatusChip
      tone={QUOTE_STATUS_TONE[status] ?? "neutral"}
      icon={QUOTE_ICON[status]}
      label={crm.quoteStatus[status] ?? status}
      className={className}
    />
  );
}

export function QuoteStatusIcon({ status }: { status: string }) {
  const Icon = QUOTE_ICON[status] ?? FileText;
  return <Icon aria-hidden />;
}

/** Plan name in a neutral chip (plans are not statuses). */
export function PlanChip({ plan, className }: { plan: string | null | undefined; className?: string }) {
  if (!plan) return <span className={cn("text-meta text-muted-foreground", className)}>{crm.common.none}</span>;
  return (
    <span className={cn("inline-flex items-center rounded-sm border bg-surface-2 px-1.5 py-0.5 text-meta font-medium", className)}>
      {crm.plan[plan] ?? plan}
    </span>
  );
}

export function StageChip({ name, className }: { name: string | null | undefined; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-sm bg-brand-soft px-2 py-0.5 text-meta font-medium text-brand", className)}>
      <Layers className="size-3.5" aria-hidden />
      {name ?? crm.common.none}
    </span>
  );
}

/**
 * Owner initials in a fixed-size circle; the full name is the accessible name and the tooltip (`decorative` when the
 * name is printed next to it).
 */
export function OwnerAvatar({ name, className, decorative }: { name: string | null | undefined; className?: string; decorative?: boolean }) {
  if (!name) return null;
  const label = dl.board.owner(name);
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      title={label}
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[11px] font-semibold text-muted-foreground",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}
