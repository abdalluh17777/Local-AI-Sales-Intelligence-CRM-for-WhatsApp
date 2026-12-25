import { useState } from "react";

import { reportCsvHref, useReport, type ReportParams } from "@/features/reports/api";
import { HBars, ReportPlaceholder } from "@/features/reports/components/charts";
import { tr } from "@/features/reports/i18n";
import { FUNNEL_GROUPS, placeholderState, readFunnel, type FunnelRowView } from "@/features/reports/model";
import { ChartCard, DataTable } from "@/features/shared-wa/components/ChartCard";
import { Panel, SimpleSelect } from "@/features/shared-wa/components/form";
import { labelOf } from "@/features/shared-wa/i18n";
import { optionsOf } from "@/features/shared-wa/utils";
import { formatNumber, formatPercent } from "@/lib/format";

const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : formatPercent(v / 100));

/** القمع: totals by step (chart + table) and the rows by the chosen group. */
export function FunnelTab({ period }: { period: ReportParams }) {
  const [groupBy, setGroupBy] = useState<string>("audit_class");
  const params = { ...period, group_by: groupBy };
  const q = useReport("funnel", params);
  const f = readFunnel(q.data);
  const total = f.total;
  const state = placeholderState(q, !total || (total.counts.targeted ?? 0) + (total.counts.sent ?? 0) === 0);
  const steps = f.steps;
  const chartData = steps.map((s) => ({ label: labelOf(tr.steps, s), value: total?.counts[s] ?? 0 }));
  const groupLabel = labelOf(tr.funnelGroups, groupBy);

  const rowCells = (r: FunnelRowView) => {
    const cells: Record<string, string> = { label: r.label };
    for (const s of [...steps, "lost"]) cells[s] = formatNumber(r.counts[s] ?? 0);
    cells.overall = pct(r.overall);
    return cells;
  };

  return (
    <div className="flex flex-col gap-4">
      <ChartCard
        title={tr.funnelTitle}
        description={f.unit ? `${tr.funnelDescription} · ${labelOf(tr.unit, f.unit)}` : tr.funnelDescription}
        csvHref={reportCsvHref("funnel", params)}
        height={Math.max(260, steps.length * 34)}
        testId="funnel-card"
        controls={
          <SimpleSelect
            value={groupBy}
            onChange={(v) => setGroupBy(v ?? "audit_class")}
            options={optionsOf(tr.funnelGroups, [...FUNNEL_GROUPS])}
            label={tr.groupBy}
            size="sm"
            className="w-36"
            testId="funnel-group-by"
          />
        }
        placeholder={state ? <ReportPlaceholder state={state} error={q.error} onRetry={() => void q.refetch()} /> : undefined}
        chart={<HBars data={chartData} name={tr.count} labelWidth={96} />}
        table={
          <DataTable
            label={tr.funnelTitle}
            columns={[
              { key: "step", label: tr.step },
              { key: "count", label: tr.count, numeric: true },
              { key: "conversion", label: tr.conversion, numeric: true },
            ]}
            rows={steps.map((s, i) => ({
              step: labelOf(tr.steps, s),
              count: formatNumber(total?.counts[s] ?? 0),
              conversion: i === 0 ? "—" : pct(total?.conversion[s]),
            }))}
          />
        }
      />
      {!state && f.rows.length ? (
        <Panel title={tr.byGroup(groupLabel)} testId="funnel-groups" bodyClassName="p-0 pt-2">
          <div className="overflow-x-auto">
            <DataTable
              label={tr.byGroup(groupLabel)}
              columns={[
                { key: "label", label: groupLabel },
                ...[...steps, "lost"].map((s) => ({ key: s, label: labelOf(tr.steps, s), numeric: true })),
                { key: "overall", label: tr.overall, numeric: true },
              ]}
              rows={[...f.rows.map(rowCells), ...(total ? [{ ...rowCells(total), label: tr.total }] : [])]}
            />
          </div>
          <p className="px-4 py-2 text-meta text-muted-foreground">{`${tr.overall}: ${tr.overallHint}`}</p>
        </Panel>
      ) : null}
    </div>
  );
}
