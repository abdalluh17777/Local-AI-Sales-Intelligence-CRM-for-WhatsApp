import { RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { MarkdownLite } from "@/features/shared-crm/components/MarkdownLite";
import { useDigest, useRefreshDigest } from "@/features/today/api";
import { todayText } from "@/features/today/i18n";
import { errorMessage } from "@/lib/api/client";

/** AI daily digest (GET /api/ai/digest): an AI card (spark icon, accent-soft surface); hidden when 404/503. */
export function DigestCard() {
  const digest = useDigest();
  const refresh = useRefreshDigest();
  const [busy, setBusy] = useState(false);
  const data = digest.data;
  if (!data || !data.digest_md.trim()) return null;

  function onRefresh() {
    setBusy(true);
    refresh()
      .catch((err: unknown) => toast.error(`${todayText.digest.failed}: ${errorMessage(err)}`))
      .finally(() => setBusy(false));
  }

  return (
    <section
      aria-label={todayText.digest.title}
      className="rounded-xl border border-brand/30 bg-brand-soft p-4"
      data-testid="digest-card"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-title font-semibold">
          <Sparkles className="size-5 text-brand" aria-hidden />
          {todayText.digest.title}
        </h2>
        <div className="flex items-center gap-2">
          {data.cached ? <span className="text-meta text-muted-foreground">{todayText.digest.cached}</span> : null}
          <Button variant="ghost" size="sm" onClick={onRefresh} disabled={busy}>
            <RefreshCw className={busy ? "animate-spin" : undefined} aria-hidden />
            {busy ? todayText.digest.refreshing : todayText.digest.refresh}
          </Button>
        </div>
      </div>
      <MarkdownLite text={data.digest_md} />
    </section>
  );
}
