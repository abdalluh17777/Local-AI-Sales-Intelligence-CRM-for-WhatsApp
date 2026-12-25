import { TriangleAlert, WifiOff } from "lucide-react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";
import { useHealth } from "@/features/health/api";
import { bannerState, isUnreachable } from "@/features/health/model";
import { useOnline } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";

/**
 * One full-width banner under the top bar, only when needed; the most severe wins (DESIGN.md 2). No internet
 * comes first: the CRM itself keeps working on this PC, but WhatsApp cannot send or receive.
 */
export function Banner() {
  const health = useHealth();
  const online = useOnline();
  const state = bannerState(health.data, health.isError && isUnreachable(health.error));
  if (!online) {
    return (
      <div
        role="status"
        data-banner="offline"
        className="flex items-center gap-3 border-b border-warn/30 bg-warn-soft px-4 py-2 text-sm text-foreground"
      >
        <WifiOff className="size-4 shrink-0 text-warn" aria-hidden />
        <span className="min-w-0 flex-1">{ar.offline.banner}</span>
      </div>
    );
  }
  if (!state) return null;
  return (
    <div
      role="status"
      data-banner={state.kind}
      className="flex items-center gap-3 border-b border-bad/30 bg-bad-soft px-4 py-2 text-sm text-foreground"
    >
      <TriangleAlert className="size-4 shrink-0 text-bad" aria-hidden />
      <span className="min-w-0 flex-1">{state.message}</span>
      {state.actionTo && state.actionLabel ? (
        <Button asChild size="sm" variant="outline">
          <Link to={state.actionTo}>{state.actionLabel}</Link>
        </Button>
      ) : null}
    </div>
  );
}
