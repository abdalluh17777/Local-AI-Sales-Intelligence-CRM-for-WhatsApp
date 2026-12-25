import { useCallback } from "react";
import { isRouteErrorResponse, useRevalidator, useRouteError } from "react-router";

import { ErrorFallback } from "@/components/ErrorBoundary";
import { ErrorState } from "@/components/ErrorState";
import { ServerDown } from "@/components/ServerDown";
import { isUnreachable } from "@/features/health/model";
import NotFoundPage from "@/features/system/pages/NotFoundPage";

/**
 * Router errorElement. At the root (outside the shell) an unreachable API shows the full-page "الخادم لا يستجيب"
 * card that polls /health; inside the shell errors stay inline so navigation keeps working.
 */
export function RouteError({ inShell = false }: { inShell?: boolean }) {
  const error = useRouteError();
  const revalidator = useRevalidator();
  const retry = useCallback(() => void revalidator.revalidate(), [revalidator]);

  if (isRouteErrorResponse(error) && error.status === 404) {
    return inShell ? <NotFoundPage /> : <div className="p-6"><NotFoundPage /></div>;
  }
  if (isUnreachable(error)) {
    return inShell ? <ErrorState error={error} onRetry={retry} /> : <ServerDown onRecovered={retry} />;
  }
  if (!inShell) console.error(error);
  return (
    <div className={inShell ? undefined : "p-6"}>
      <ErrorFallback onReset={retry} />
    </div>
  );
}
