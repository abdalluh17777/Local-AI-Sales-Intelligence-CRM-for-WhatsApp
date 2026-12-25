import { CircleAlert, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

interface ErrorStateProps {
  error: unknown;
  onRetry?: () => void;
  title?: string;
  className?: string;
}

/** Inline error card with the Arabic message from the API and a retry button (DESIGN.md 8). */
export function ErrorState({ error, onRetry, title = ar.errors.loadFailed, className }: ErrorStateProps) {
  return (
    <div role="alert" className={cn("flex items-start gap-3 rounded-xl border border-bad/30 bg-bad-soft p-4", className)}>
      <CircleAlert className="mt-0.5 size-5 shrink-0 text-bad" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-foreground">{title}</p>
        <p className="text-sm text-muted-foreground">{errorMessage(error)}</p>
      </div>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCw aria-hidden />
          {ar.common.retry}
        </Button>
      ) : null}
    </div>
  );
}
