// Forecast of open deals by expected close month (GET /api/deals/forecast?months=3): count, value and weighted
// value per month with plain CSS bars (each bar is labelled by the numbers next to it), plus total / overdue /
// unscheduled buckets.

import { ChartNoAxesColumn } from "lucide-react";

import { ErrorState } from "@/components/ErrorState";
import { Skeleton } from "@/components/ui/skeleton";
import { useForecast } from "@/features/deals/api";
import { monthLabel } from "@/features/deals/helpers";
import { dl } from "@/features/deals/i18n";
import { MoneySar, Panel } from "@/features/shared-crm/components/bits";
import { formatSar } from "@/features/shared-crm/format";
import type { Forecast } from "@/features/shared-crm/types";
import { formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

type Bucket = Forecast["total"];

function BucketTile({ label, bucket, tone, testId }: { label: string; bucket: Bucket; tone?: "warn"; testId: string }) {
  return (
    <div
      data-testid={testId}
      className={cn("flex min-w-0 flex-col gap-0.5 rounded-lg border px-3 py-2", tone === "warn" && bucket.count > 0 && "border-warn/40 bg-warn-soft")}
    >
      <span className="text-meta text-muted-foreground">{label}</span>
      <MoneySar value={bucket.value_sar} className="text-title font-semibold" />
      <span className="text-meta text-muted-foreground">
        <span className="tabular">{dl.forecast.bucketLine(bucket.count)}</span> · {dl.forecast.weightedOf(formatSar(bucket.weighted_sar))}
      </span>
    </div>
  );
}

function ForecastBody({ data }: { data: Forecast }) {
  const max = Math.max(1, ...data.months.map((m) => m.value_sar));
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
  return (
    <div className="flex flex-col gap-4">
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm" aria-label={dl.forecast.title}>
          <thead>
            <tr className="border-b text-meta text-muted-foreground">
              <th scope="col" className="py-2 pe-3 text-start font-semibold">{dl.forecast.month}</th>
              <th scope="col" className="py-2 pe-3 text-start font-semibold">{dl.forecast.count}</th>
              <th scope="col" className="py-2 pe-3 text-start font-semibold">{dl.forecast.value}</th>
              <th scope="col" className="py-2 pe-3 text-start font-semibold">{dl.forecast.weighted}</th>
              <th scope="col" className="w-2/5 py-2 text-start font-semibold">
                <span className="sr-only">{dl.forecast.bar}</span>
                <span aria-hidden className="flex items-center gap-3 font-normal">
                  <span className="flex items-center gap-1">
                    <span className="inline-block h-2 w-3 rounded-sm bg-brand-soft ring-1 ring-brand/30" />
                    {dl.forecast.legendValue}
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="inline-block h-2 w-3 rounded-sm bg-primary" />
                    {dl.forecast.legendWeighted}
                  </span>
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.months.map((m) => (
              <tr key={m.month} className="border-b last:border-0" data-testid="forecast-month">
                <th scope="row" className="py-2 pe-3 text-start font-medium whitespace-nowrap">
                  {monthLabel(m.month)}
                </th>
                <td className="py-2 pe-3 tabular">{formatNumber(m.count)}</td>
                <td className="py-2 pe-3">
                  <MoneySar value={m.value_sar} />
                </td>
                <td className="py-2 pe-3">
                  <MoneySar value={m.weighted_sar} className="font-semibold" />
                </td>
                <td className="py-2" aria-hidden>
                  <div className="relative h-4 w-full rounded-sm bg-surface-2">
                    {m.value_sar > 0 ? (
                      <div className="absolute inset-y-0 start-0 rounded-sm bg-brand-soft ring-1 ring-brand/30" style={{ width: pct(m.value_sar) }} />
                    ) : null}
                    {m.weighted_sar > 0 ? (
                      <div className="absolute inset-y-1 start-0 rounded-sm bg-primary" style={{ width: pct(m.weighted_sar) }} />
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <BucketTile label={dl.forecast.total} bucket={data.total} testId="forecast-total" />
        <BucketTile label={dl.forecast.overdue} bucket={data.overdue} tone="warn" testId="forecast-overdue" />
        <BucketTile label={dl.forecast.unscheduled} bucket={data.unscheduled} testId="forecast-unscheduled" />
      </div>
    </div>
  );
}

export function ForecastCard({ pipelineId, ownerId }: { pipelineId?: string; ownerId?: string }) {
  const forecast = useForecast({ months: 3, pipeline_id: pipelineId, owner_user_id: ownerId });
  const showSkeleton = useDelayedFlag(forecast.isPending);
  return (
    <Panel
      testId="forecast-card"
      title={
        <span className="flex items-center gap-2">
          <ChartNoAxesColumn className="size-5 text-muted-foreground" aria-hidden />
          {dl.forecast.title}
        </span>
      }
    >
      <p className="-mt-2 mb-3 text-sm text-muted-foreground">{dl.forecast.description}</p>
      {forecast.isPending ? (
        showSkeleton ? (
          <div className="flex flex-col gap-2" aria-hidden>
            <Skeleton className="h-8" />
            <Skeleton className="h-8" />
            <Skeleton className="h-8" />
          </div>
        ) : (
          <div className="h-24" />
        )
      ) : forecast.isError ? (
        <ErrorState error={forecast.error} onRetry={() => void forecast.refetch()} />
      ) : (
        <ForecastBody data={forecast.data} />
      )}
    </Panel>
  );
}
