import { useQuery } from "@tanstack/react-query";
import { LoaderCircle, ServerCrash } from "lucide-react";
import { useEffect, useEffectEvent } from "react";

import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";

/** Full-page "the server does not answer" card; polls /api/health and calls onRecovered when it answers. */
export function ServerDown({ onRecovered }: { onRecovered: () => void }) {
  const probe = useQuery({
    queryKey: ["health", "probe"],
    queryFn: ({ signal }) => api.get<unknown>("/api/health", { signal, silent401: true }),
    refetchInterval: 3000,
    retry: false,
    gcTime: 0,
    meta: { silent: true },
  });

  const recovered = useEffectEvent(onRecovered);
  useEffect(() => {
    if (probe.isSuccess) recovered();
  }, [probe.isSuccess]);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg p-4">
      <title>{`${ar.serverDown.title} · ${ar.app.name}`}</title>
      <div role="alert" className="flex w-full max-w-md flex-col items-center gap-3 rounded-xl border bg-card p-8 text-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-bad-soft text-bad">
          <ServerCrash className="size-6" aria-hidden />
        </span>
        <h1 className="text-section font-semibold">{ar.serverDown.title}</h1>
        <p className="text-sm text-muted-foreground">{ar.serverDown.body}</p>
        <p className="text-meta text-muted-foreground">
          {ar.serverDown.logHint} <Ltr className="font-mono">{ar.serverDown.logPath}</Ltr>
        </p>
        <p className="flex items-center gap-2 text-meta text-muted-foreground" aria-live="polite">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
          {ar.serverDown.polling}
        </p>
        <Button variant="outline" onClick={() => void probe.refetch()}>
          {ar.common.retry}
        </Button>
      </div>
    </div>
  );
}
