import { RefreshCcw } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Bar, BarChart, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCampaignResults, useRerunExcluded, type FunnelCounts } from "@/features/campaigns/api";
import { ct } from "@/features/campaigns/i18n";
import { reasonText } from "@/features/campaigns/model";
import { ChartCard, ChartTooltip, DataTable } from "@/features/shared-wa/components/ChartCard";
import { Panel, UnavailableCard } from "@/features/shared-wa/components/form";
import { isUnavailable } from "@/features/shared-wa/api";
import { BAR_RADIUS_H, RTL_X, SERIES } from "@/features/shared-wa/viz";
import { formatNumber, formatPercent } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";

const rt = ct.results;
const STAGES = ["sent", "delivered", "read", "replied", "opted_out", "failed"] as const;

function funnelRows(f: FunnelCounts) {
  return STAGES.map((k) => {
    const n = Number(f[k]) || 0;
    return { key: k, label: rt.stages[k] ?? k, count: n, rate: f.sent ? n / f.sent : null };
  });
}

/** Results: funnel (horizontal bars + table), per-variant comparison, exclusion reasons, re-run for the excluded. */
export function ResultsTab({ campaignId }: { campaignId: string }) {
  const navigate = useNavigate();
  const results = useCampaignResults(campaignId, true);
  const rerun = useRerunExcluded(campaignId);
  const [confirm, setConfirm] = useState(false);
  const showSkeleton = useDelayedFlag(results.isPending);

  if (results.isPending) return showSkeleton ? <Skeleton className="h-80 w-full" /> : null;
  if (results.isError) {
    return isUnavailable(results.error) ? (
      <UnavailableCard />
    ) : (
      <ErrorState error={results.error} onRetry={() => void results.refetch()} />
    );
  }
  const data = results.data;
  const rows = funnelRows(data.funnel);
  const excluded = Object.entries(data.excluded ?? {}).filter(([, n]) => n > 0);
  // Excluded rows have no variant: their group has no recipients and is left out of the comparison.
  const variants = data.by_variant.filter((v) => v.recipients > 0);
  const variantColumns = [
    { key: "label", label: rt.variant },
    { key: "recipients", label: ct.launch.recipients, numeric: true },
    { key: "sent", label: rt.stages.sent ?? "", numeric: true },
    { key: "delivered", label: rt.stages.delivered ?? "", numeric: true },
    { key: "read", label: rt.stages.read ?? "", numeric: true },
    { key: "replied", label: rt.stages.replied ?? "", numeric: true },
    { key: "reply_rate", label: rt.replyRate, numeric: true },
    { key: "read_rate", label: rt.readRate, numeric: true },
    { key: "opted_out", label: rt.stages.opted_out ?? "", numeric: true },
    { key: "failed", label: rt.stages.failed ?? "", numeric: true },
  ];

  return (
    <div className="flex flex-col gap-4" data-testid="results-tab">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground tabular">{rt.recipients(formatNumber(data.funnel.recipients))}</p>
        <Button type="button" variant="outline" onClick={() => setConfirm(true)} disabled={rerun.isPending} data-testid="rerun-excluded">
          <RefreshCcw aria-hidden />
          {rt.rerun}
        </Button>
      </div>

      <ChartCard
        title={rt.funnel}
        description={rt.funnelHint}
        testId="funnel-chart"
        height={260}
        chart={
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 8, bottom: 4, left: 36 }}>
              <XAxis type="number" {...RTL_X} allowDecimals={false} tickLine={false} axisLine={false} />
              <YAxis type="category" dataKey="label" orientation="right" width={96} tickLine={false} />
              <Tooltip cursor={{ fill: "var(--surface-2)" }} content={<ChartTooltip />} />
              <Bar dataKey="count" name={rt.count} fill={SERIES[0]} radius={BAR_RADIUS_H} maxBarSize={24} isAnimationActive={false}>
                {/* reversed axis: Recharts' "right" is the bar's data end (left on screen) */}
                <LabelList dataKey="count" position="right" />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        }
        table={
          <DataTable
            label={rt.funnel}
            columns={[
              { key: "label", label: rt.stage },
              { key: "count", label: rt.count, numeric: true },
              { key: "rate", label: rt.rate, numeric: true },
            ]}
            rows={rows.map((r) => ({ label: r.label, count: formatNumber(r.count), rate: formatPercent(r.rate) }))}
          />
        }
      />

      <Panel title={rt.variants} testId="variant-results">
        {variants.length ? (
          <div className="overflow-x-auto">
            <DataTable
              label={rt.variantsLabel}
              columns={variantColumns}
              rows={variants.map((v) => ({
                label: <bdi dir="auto">{v.label}</bdi>,
                recipients: formatNumber(v.recipients),
                sent: formatNumber(v.sent),
                delivered: formatNumber(v.delivered),
                read: formatNumber(v.read),
                replied: formatNumber(v.replied),
                reply_rate: formatPercent(v.reply_rate),
                read_rate: formatPercent(v.read_rate),
                opted_out: formatNumber(v.opted_out),
                failed: formatNumber(v.failed),
              }))}
            />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{rt.noVariants}</p>
        )}
      </Panel>

      <Panel title={rt.excluded} testId="excluded-reasons">
        {excluded.length ? (
          <ul className="flex flex-col gap-1">
            {excluded.map(([code, n]) => (
              <li key={code} data-reason={code} className="flex items-center justify-between gap-3 border-b py-1 text-sm last:border-0">
                <span>{reasonText(code)}</span>
                <span className="font-semibold tabular">{formatNumber(n)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{rt.noExcluded}</p>
        )}
      </Panel>

      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={rt.rerunTitle}
        description={rt.rerunBody}
        confirmLabel={rt.rerunConfirm}
        onConfirm={async () => {
          const created = await rerun.mutateAsync();
          toast.success(rt.rerunDone);
          void navigate(`/campaigns/${created.id}/wizard?step=1`);
        }}
      />
    </div>
  );
}
