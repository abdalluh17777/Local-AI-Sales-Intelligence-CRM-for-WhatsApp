import type { ReactNode } from "react";

import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  /** Primary action(s), rendered at the end side. */
  actions?: ReactNode;
  /** Extra content under the title row (filters, tabs). */
  children?: ReactNode;
  className?: string;
}

/** Page title (h1), one-line description and the primary action at the end (DESIGN.md 4). Sets the tab title. */
export function PageHeader({ title, description, actions, children, className }: PageHeaderProps) {
  return (
    <div className={cn("mb-6 flex flex-col gap-4", className)}>
      <title>{`${title} · ${ar.app.name}`}</title>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3" data-testid="page-header">
        <div className="min-w-0 max-w-full">
          <h1 className="text-page font-semibold break-words text-foreground">{title}</h1>
          {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {/* No shrink-0: on a narrow screen (390 px) the actions wrap to a second row, and their buttons wrap
            inside it, instead of pushing the page wider than the viewport. */}
        {actions ? (
          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2" data-testid="page-header-actions">
            {actions}
          </div>
        ) : null}
      </div>
      {children}
    </div>
  );
}
