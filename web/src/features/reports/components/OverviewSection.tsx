import { Download } from "lucide-react";

import { ErrorState } from "@/components/ErrorState";
import { KpiTile } from "@/components/KpiTile";
import { Button } from "@/components/ui/button";
import { reportCsvHref, useReport } from "@/features/reports/api";
import { tr } from "@/features/reports/i18n";
import { isReportUnavailable, readOverview, type Range } from "@/features/reports/model";
import { IntentChip } from "@/features/shared-wa/components/chips";
import { Panel, UnavailableCard } from "@/features/shared-wa/components/form";
import { wa } from "@/features/shared-wa/i18n";
import { formatNumber, formatPercent } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { Skeleton } from "@/components/ui/skeleton";

/** KPI tiles from GET /api/reports/overview?range=, the top intents and the AI suggestion decisions. */
export function OverviewSection({ range }: { range: Range }) {
  const params = { range };
  const q = useReport("overview", params);
  const loading = q.isPending;
  const showSkeleton = useDelayedFlag(loading);

  if (q.isError && q.data === undefined) {
    return isReportUnavailable(q.error) ? (
      <UnavailableCard />
    ) : (
      <ErrorState error={q.error} onRetry={() => void q.refetch()} />
    );
  }
  const o = readOverview(q.data);
  const total = o.ai.accepted + o.ai.edited + o.ai.rejected;
  const maxIntent = Math.max(1, ...o.intents.map((i) => i.count));

  return (
    <section aria-labelledby="reports-overview" className="flex flex-col gap-4" data-testid="reports-overview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="reports-overview" className="text-section font-semibold">
          {tr.overview}
        </h2>
        <Button asChild size="sm" variant="outline">
          <a href={reportCsvHref("overview", params)} download data-testid="csv-link">
            <Download aria-hidden />
            {wa.common.csv}
          </a>
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4" data-testid="kpi-tiles">
        <KpiTile
          label={tr.kpi.replyRate}
          loading={loading}
          value={formatPercent(o.replyRate)}
          delta={o.replied !== null && o.contacted !== null ? tr.kpi.replyRateDelta(formatNumber(o.replied), formatNumber(o.contacted)) : null}
        />
        <KpiTile
          label={tr.kpi.firstReply}
          loading={loading}
          value={o.avgFirstReply === null ? "—" : formatNumber(Math.round(o.avgFirstReply))}
          delta={tr.kpi.minutes}
        />
        <KpiTile
          label={tr.kpi.dealsWon}
          loading={loading}
          value={formatNumber(o.dealsWon)}
          delta={o.dealsWonValue !== null ? wa.common.sar(formatNumber(Math.round(o.dealsWonValue))) : null}
        />
        <KpiTile
          label={tr.kpi.messagesSent}
          loading={loading}
          value={formatNumber(o.messagesSent)}
          delta={o.messagesReceived !== null ? tr.kpi.received(formatNumber(o.messagesReceived)) : null}
        />
        <KpiTile label={tr.kpi.optOuts} loading={loading} value={formatNumber(o.optOuts)} />
        <KpiTile label={tr.kpi.conversationsOpen} loading={loading} value={formatNumber(o.conversationsOpen)} />
        <KpiTile label={tr.kpi.campaignsRunning} loading={loading} value={formatNumber(o.campaignsRunning)} />
        <KpiTile
          label={tr.kpi.aiAcceptance}
          loading={loading}
          value={formatPercent(o.ai.rate)}
          delta={total ? tr.kpi.aiDelta(formatNumber(o.ai.accepted), formatNumber(o.ai.edited), formatNumber(o.ai.rejected)) : null}
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={tr.topIntents} description={tr.topIntentsHint} testId="top-intents">
          {loading ? (
            showSkeleton ? (
              <Skeleton className="h-32 w-full" />
            ) : null
          ) : o.intents.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr.noIntents}</p>
          ) : (
            <ol className="flex flex-col gap-2">
              {o.intents.map((i) => (
                <li key={i.intent || i.label} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-sm">
                  <span className="min-w-0 truncate">
                    {wa.intent[i.intent] ? <IntentChip intent={i.intent} /> : <span dir="auto">{i.label}</span>}
                  </span>
                  <span aria-hidden className="h-2 overflow-hidden rounded-full bg-surface-2">
                    <span className="block h-full rounded-full bg-primary/70" style={{ width: `${Math.round((i.count / maxIntent) * 100)}%` }} />
                  </span>
                  <span className="font-semibold tabular">{formatNumber(i.count)}</span>
                </li>
              ))}
            </ol>
          )}
        </Panel>
        <Panel title={tr.aiSuggestions} testId="ai-suggestions">
          {loading ? (
            showSkeleton ? (
              <Skeleton className="h-32 w-full" />
            ) : null
          ) : (
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(
                [
                  [tr.ai.accepted, o.ai.accepted],
                  [tr.ai.edited, o.ai.edited],
                  [tr.ai.rejected, o.ai.rejected],
                  [tr.ai.pending, o.ai.pending],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="flex flex-col gap-0.5 rounded-lg bg-surface-2 p-3">
                  <dt className="text-meta text-muted-foreground">{label}</dt>
                  <dd className="text-title font-semibold tabular">{formatNumber(value)}</dd>
                </div>
              ))}
            </dl>
          )}
        </Panel>
      </div>
    </section>
  );
}
