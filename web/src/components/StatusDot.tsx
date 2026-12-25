import type { LucideIcon } from "lucide-react";

import type { Tone } from "@/lib/status";
import { cn } from "@/lib/utils";

const DOT: Record<Tone, string> = {
  ok: "bg-ok",
  info: "bg-info",
  warn: "bg-warn",
  bad: "bg-bad",
  neutral: "bg-faint",
};

const CHIP: Record<Tone, string> = {
  ok: "bg-ok-soft text-ok",
  info: "bg-info-soft text-info",
  warn: "bg-warn-soft text-warn",
  bad: "bg-bad-soft text-bad",
  neutral: "bg-surface-2 text-muted-foreground",
};

interface StatusDotProps {
  tone: Tone;
  /** Always required: status is never colour alone. Visible with `showLabel`, otherwise screen-reader only. */
  label: string;
  showLabel?: boolean;
  className?: string;
}

/** Coloured dot plus a label (visible or screen-reader only). */
export function StatusDot({ tone, label, showLabel = false, className }: StatusDotProps) {
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)} data-tone={tone}>
      <span aria-hidden className={cn("inline-block size-2.5 shrink-0 rounded-full", DOT[tone])} />
      <span className={showLabel ? "text-sm" : "sr-only"}>{label}</span>
    </span>
  );
}

/** Status chip: icon + label on a soft background (DESIGN.md 5). */
export function StatusChip({ tone, label, icon: Icon, className }: { tone: Tone; label: string; icon?: LucideIcon; className?: string }) {
  return (
    <span
      className={cn("inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-meta font-medium", CHIP[tone], className)}
      data-tone={tone}
    >
      {Icon ? <Icon className="size-3.5" aria-hidden /> : <span aria-hidden className={cn("size-1.5 rounded-full", DOT[tone])} />}
      {label}
    </span>
  );
}
