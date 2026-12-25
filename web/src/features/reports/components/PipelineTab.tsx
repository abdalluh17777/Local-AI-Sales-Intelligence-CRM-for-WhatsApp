import { KpiTile } from "@/components/KpiTile";
import { StatusChip } from "@/components/StatusDot";
import { reportCsvHref, useReport, type ReportParams } from "@/features/reports/api";
import { ReportPlaceholder, VBars } from "@/features/reports/components/charts";
import { tr } from "@/features/reports/i18n";
import { formatMonth, formatSar, placeholderState, readPipeline } from "@/features/reports/model";
import { ChartCard, DataTable } from "@/features/shared-wa/components/ChartCard";
import { Panel } from "@/features/shared-wa/components/form";
import { formatNumber, formatPercent } from "@/lib/format";

/** خط المبيعات: open/won/lost/win-rate tiles, stages, won/lost by month, forecast by month, lost reasons. */
export function PipelineTab({ period }: { period: ReportParams }) {
  const q = useReport("pipeline", period);
  const p = readPipeline(q.data);
  const csv = reportCsvHref("pipeline", period);
  const state = placeholderState(q, false);
  const loading = q.isPending;
  const retry = () => void q.refetch();

  if (state === "unavailable" || state === "error") return <ReportPlaceholder state={state} error={q.error} onRetry={retry} />;

  const monthsEmpty = p.byMonth.every((m) => m.wonCount + m.lostCount === 0);
  const forecastEmpty = p.forecast.length === 0;

  return (
    <div className="flex flex-col gap-4" data-testid="pipeline-tab">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
        <KpiTile label={tr.pipelineOpen} loading={loading} value={formatNumber(p.open.count)} delta={formatSar(p.open.value)} />
        <KpiTile label={tr.pipelineWeighted} loading={loading} value={formatNumber(p.openWeighted === null ? null : Math.round(p.openWeighted))} delta="ر.س" />
        <KpiTile label={tr.pipelineWon} loading={loading} value={formatNumber(p.won.count)} delta={formatSar(p.won.value)} />
        <KpiTile label={tr.pipelineLost} loading={loading} value={formatNumber(p.lost.count)} delta={formatSar(p.lost.value)} />
        <KpiTile
          label={tr.winRate}
          loading={loading}
          value={formatPercent(p.winRate)}
          delta={p.avgDaysToWin !== null ? tr.avgDaysToWin(formatNumber(Math.round(p.avgDaysToWin))) : null}
        />
      </div>

      <Panel title={tr.stages} testId="pipeline-stages" bodyClassName="p-0 pt-2">
        {loading ? (
          <div className="p-4">
            <ReportPlaceholder state="loading" height={160} />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <DataTable
              label={tr.stages}
              columns={[
                { key: "name", label: tr.stage },
                { key: "probability", label: tr.probability, numeric: true },
                { key: "count", label: tr.count, numeric: true },
                { key: "value", label: tr.value, numeric: true },
                { key: "weighted", label: tr.weighted, numeric: true },
              ]}
              rows={p.stages.map((s) => ({
                name: (
                  <span className="inline-flex items-center gap-2">
                    <span dir="auto">{s.name}</span>
                    {s.isWon ? <StatusChip tone="ok" label={tr.stageWon} /> : s.isLost ? <StatusChip tone="bad" label={tr.stageLost} /> : null}
                  </span>
                ),
                probability: s.probability === null ? "—" : formatPercent(s.probability / 100),
                count: formatNumber(s.count),
                value: formatSar(s.value),
                weighted: formatSar(s.weighted),
              }))}
            />
          </div>
        )}
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <ChartCard
          title={tr.byMonth}
          description={tr.byMonthHint}
          csvHref={csv}
          testId="pipeline-months"
          placeholder={loading || monthsEmpty ? <ReportPlaceholder state={loading ? "loading" : "empty"} /> : undefined}
          chart={
            <VBars
              data={p.byMonth.map((m) => ({ month: m.month, won: m.wonCount, lost: m.lostCount }))}
              categoryKey="month"
              categoryFormat={formatMonth}
              tooltipLabel={formatMonth}
              stacked
              series={[
                { key: "won", name: tr.won },
                { key: "lost", name: tr.lost },
              ]}
            />
          }
          table={
            <DataTable
              label={tr.byMonth}
              columns={[
                { key: "month", label: tr.month },
                { key: "won", label: tr.won, numeric: true },
                { key: "wonValue", label: tr.wonValue, numeric: true },
                { key: "lost", label: tr.lost, numeric: true },
                { key: "lostValue", label: tr.lostValue, numeric: true },
              ]}
              rows={p.byMonth.map((m) => ({
                month: formatMonth(m.month),
                won: formatNumber(m.wonCount),
                wonValue: formatSar(m.wonValue),
                lost: formatNumber(m.lostCount),
                lostValue: formatSar(m.lostValue),
              }))}
            />
          }
        />
        <ChartCard
          title={tr.forecast}
          description={tr.forecastHint(formatSar(p.overdue.value), formatSar(p.unscheduled.value))}
          csvHref={csv}
          testId="pipeline-forecast"
          placeholder={loading || forecastEmpty ? <ReportPlaceholder state={loading ? "loading" : "empty"} /> : undefined}
          chart={
            <VBars
              data={p.forecast.map((m) => ({ month: m.month, value: m.value, weighted: m.weighted }))}
              categoryKey="month"
              categoryFormat={formatMonth}
              tooltipLabel={formatMonth}
              format={formatNumber}
              yWidth={80}
              series={[
                { key: "value", name: tr.value },
                { key: "weighted", name: tr.weighted },
              ]}
            />
          }
          table={
            <DataTable
              label={tr.forecast}
              columns={[
                { key: "month", label: tr.month },
                { key: "count", label: tr.count, numeric: true },
                { key: "value", label: tr.value, numeric: true },
                { key: "weighted", label: tr.weighted, numeric: true },
              ]}
              rows={p.forecast.map((m) => ({
                month: formatMonth(m.month),
                count: formatNumber(m.count),
                value: formatSar(m.value),
                weighted: formatSar(m.weighted),
              }))}
            />
          }
        />
      </div>

      <Panel title={tr.lostReasons} testId="pipeline-lost-reasons" bodyClassName={p.lostReasons.length ? "p-0 pt-2" : undefined}>
        {loading ? (
          <ReportPlaceholder state="loading" height={120} />
        ) : p.lostReasons.length ? (
          <div className="overflow-x-auto">
            <DataTable
              label={tr.lostReasons}
              columns={[
                { key: "reason", label: tr.reason },
                { key: "count", label: tr.count, numeric: true },
                { key: "value", label: tr.value, numeric: true },
              ]}
              rows={p.lostReasons.map((r) => ({ reason: <span dir="auto">{r.reason}</span>, count: formatNumber(r.count), value: formatSar(r.value) }))}
            />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{tr.noLostReasons}</p>
        )}
      </Panel>
    </div>
  );
}
