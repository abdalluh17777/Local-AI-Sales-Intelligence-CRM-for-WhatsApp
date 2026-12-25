import type { ReactNode } from "react";

import { reportCsvHref, useReport, type ReportParams } from "@/features/reports/api";
import { HBars, ReportPlaceholder } from "@/features/reports/components/charts";
import { tr } from "@/features/reports/i18n";
import { formatMinutes, placeholderState, readResponseTimes, type DistributionView } from "@/features/reports/model";
import { ChartCard, DataTable } from "@/features/shared-wa/components/ChartCard";
import { formatNumber } from "@/lib/format";

function DistributionCard({
  title,
  hint,
  dist,
  csv,
  placeholder,
  testId,
}: {
  title: string;
  hint: string;
  dist: DistributionView;
  csv: string;
  placeholder: ReactNode;
  testId: string;
}) {
  const stats = tr.distStats(formatMinutes(dist.avg), formatMinutes(dist.median), formatNumber(dist.unanswered));
  const empty = dist.buckets.every((b) => b.count === 0);
  return (
    <ChartCard
      title={title}
      description={
        placeholder ? (
          hint
        ) : (
          <>
            {hint}
            <br />
            <span className="tabular" data-testid="dist-stats">
              {stats}
            </span>
          </>
        )
      }
      csvHref={csv}
      height={240}
      testId={testId}
      placeholder={placeholder ?? (empty ? <ReportPlaceholder state="empty" /> : undefined)}
      chart={<HBars data={dist.buckets.map((b) => ({ label: b.label, value: b.count }))} name={tr.count} labelWidth={124} />}
      table={
        <DataTable
          label={title}
          columns={[
            { key: "bucket", label: tr.bucket },
            { key: "count", label: tr.count, numeric: true },
          ]}
          rows={dist.buckets.map((b) => ({ bucket: b.label, count: formatNumber(b.count) }))}
        />
      }
    />
  );
}

/** أوقات الاستجابة: the customers' first reply and the team's answer, as bucket distributions. */
export function ResponseTimesTab({ period }: { period: ReportParams }) {
  const q = useReport("response-times", period);
  const { first, operator } = readResponseTimes(q.data);
  const state = placeholderState(q, false);
  const csv = reportCsvHref("response-times", period);
  const placeholder = state ? <ReportPlaceholder state={state} error={q.error} onRetry={() => void q.refetch()} /> : null;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <DistributionCard title={tr.firstReplyTitle} hint={tr.firstReplyHint} dist={first} csv={csv} placeholder={placeholder} testId="first-reply-card" />
      <DistributionCard title={tr.operatorTitle} hint={tr.operatorHint} dist={operator} csv={csv} placeholder={placeholder} testId="operator-reply-card" />
    </div>
  );
}
