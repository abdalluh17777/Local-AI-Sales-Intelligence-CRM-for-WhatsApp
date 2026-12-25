import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  /** Primary action (one button). */
  action?: ReactNode;
  /** Small chip above the title, e.g. the build phase of a screen that is not built yet. */
  badge?: ReactNode;
  compact?: boolean;
  className?: string;
}

/** One friendly sentence and the primary action (DESIGN.md 8). */
export function EmptyState({ icon: Icon, title, description, action, badge, compact, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed bg-card text-center",
        compact ? "px-4 py-8" : "px-6 py-16",
        className,
      )}
    >
      {Icon ? (
        <span className="flex size-12 items-center justify-center rounded-full bg-surface-2 text-muted-foreground">
          <Icon className="size-6" strokeWidth={1.75} aria-hidden />
        </span>
      ) : null}
      {badge ? <span className="rounded-sm bg-brand-soft px-2 py-0.5 text-meta font-medium text-brand">{badge}</span> : null}
      <p className="text-title font-semibold text-foreground">{title}</p>
      {description ? <p className="max-w-md text-sm text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
