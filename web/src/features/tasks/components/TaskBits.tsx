// Small display pieces of the tasks screen: priority (dot + label), kind (icon + label), status chip.

import { Ban, Circle, CircleCheck, CircleDot, Phone, Presentation, Repeat, Send, type LucideIcon } from "lucide-react";

import { StatusChip } from "@/components/StatusDot";
import { crm } from "@/features/shared-crm/i18n";
import { PRIORITY_DOT } from "@/features/tasks/helpers";
import type { Tone } from "@/lib/status";
import { cn } from "@/lib/utils";

const KIND_ICON: Record<string, LucideIcon> = {
  call: Phone,
  followup: Repeat,
  demo: Presentation,
  send: Send,
  other: Circle,
};

const STATUS_TONE: Record<string, { tone: Tone; icon: LucideIcon }> = {
  open: { tone: "info", icon: CircleDot },
  done: { tone: "ok", icon: CircleCheck },
  cancelled: { tone: "neutral", icon: Ban },
};

/** Coloured dot + priority label (visible, or read out only with `labelHidden`). */
export function PriorityBadge({ priority, labelHidden, className }: { priority: string; labelHidden?: boolean; className?: string }) {
  const label = crm.taskPriority[priority] ?? priority;
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)} data-priority={priority}>
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", PRIORITY_DOT[priority] ?? "bg-faint")} />
      <span className={labelHidden ? "sr-only" : undefined}>{labelHidden ? `${crm.tasks.priority}: ${label}` : label}</span>
    </span>
  );
}

/** Kind icon + label ("مكالمة"). */
export function KindLabel({ kind, className }: { kind: string; className?: string }) {
  const Icon = KIND_ICON[kind] ?? Circle;
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-muted-foreground", className)}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span>{crm.taskKind[kind] ?? kind}</span>
    </span>
  );
}

/** Status chip (icon + label + soft background). */
export function TaskStatusChip({ status, className }: { status: string; className?: string }) {
  const s = STATUS_TONE[status] ?? STATUS_TONE.open ?? { tone: "neutral", icon: CircleDot };
  return <StatusChip tone={s.tone} icon={s.icon} label={crm.taskStatus[status] ?? status} className={className} />;
}

/** Icon of a status (board column headers). */
export function StatusIcon({ status, className }: { status: string; className?: string }) {
  const s = STATUS_TONE[status];
  const Icon = s?.icon ?? CircleDot;
  const tone = s?.tone ?? "neutral";
  return (
    <Icon
      aria-hidden
      className={cn(
        "size-4 shrink-0",
        tone === "ok" ? "text-ok" : tone === "info" ? "text-info" : "text-muted-foreground",
        className,
      )}
    />
  );
}
