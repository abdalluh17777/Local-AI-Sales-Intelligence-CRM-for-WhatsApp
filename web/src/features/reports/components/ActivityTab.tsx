import { useState } from "react";

import { reportCsvHref, useReport, type ReportParams } from "@/features/reports/api";
import { ReportPlaceholder, VBars } from "@/features/reports/components/charts";
import { tr } from "@/features/reports/i18n";
import { ACTIVITY_GROUPS, placeholderState, readActivity, type ActivityRowView } from "@/features/reports/model";
import { ChartCard, DataTable } from "@/features/shared-wa/components/ChartCard";
import { SimpleSelect } from "@/features/shared-wa/components/form";
import { labelOf } from "@/features/shared-wa/i18n";
import { optionsOf } from "@/features/shared-wa/utils";
import { formatDate, formatNumber } from "@/lib/format";

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const oneDecimal = (n: number) => formatNumber(Math.round(n * 10) / 10);

/** النشاط: messages sent and replies handled per user, shift or day (chart) and every counter (table). */
export function ActivityTab({ period }: { period: ReportParams }) {
  const [groupBy, setGroupBy] = useState<string>("user");
  const params = { ...period, group_by: groupBy };
  const q = useReport("activity", params);
  const { rows, total } = readActivity(q.data);
  const state = placeholderState(q, rows.length === 0);
  const labelOfRow = (r: ActivityRowView) => (groupBy === "day" && isDay(r.key || r.label) ? formatDate(r.key || r.label) : r.label);
  const chartData = rows.map((r) => ({ label: labelOfRow(r), messages_sent: r.messagesSent, replies_handled: r.repliesHandled }));
  const cells = (r: ActivityRowView, label: string) => ({
    label: <span dir="auto">{label}</span>,
    sent: formatNumber(r.messagesSent),
    handled: formatNumber(r.repliesHandled),
    tasks: formatNumber(r.tasksCompleted),
    calls: formatNumber(r.callsLogged),
    activities: formatNumber(r.activitiesTotal),
    suggestions: `${formatNumber(r.accepted)} / ${formatNumber(r.edited)} / ${formatNumber(r.rejected)}`,
    hours: oneDecimal(r.shiftHours),
  });

  return (
    <ChartCard
      title={tr.activityTitle}
      description={tr.activityDescription}
      csvHref={reportCsvHref("activity", params)}
      height={300}
      testId="activity-card"
      controls={
        <SimpleSelect
          value={groupBy}
          onChange={(v) => setGroupBy(v ?? "user")}
          options={optionsOf(tr.activityGroups, [...ACTIVITY_GROUPS])}
          label={tr.groupBy}
          size="sm"
          className="w-32"
          testId="activity-group-by"
        />
      }
      placeholder={state ? <ReportPlaceholder state={state} error={q.error} onRetry={() => void q.refetch()} height={300} /> : undefined}
      chart={
        <VBars
          data={chartData}
          categoryKey="label"
          series={[
            { key: "messages_sent", name: tr.messagesSent },
            { key: "replies_handled", name: tr.repliesHandled },
          ]}
        />
      }
      table={
        <DataTable
          label={tr.activityTitle}
          columns={[
            { key: "label", label: labelOf(tr.activityGroups, groupBy) },
            { key: "sent", label: tr.messagesSent, numeric: true },
            { key: "handled", label: tr.repliesHandled, numeric: true },
            { key: "tasks", label: tr.tasksCompleted, numeric: true },
            { key: "calls", label: tr.callsLogged, numeric: true },
            { key: "activities", label: tr.activitiesTotal, numeric: true },
            { key: "suggestions", label: tr.suggestions, numeric: true },
            { key: "hours", label: tr.shiftHours, numeric: true },
          ]}
          rows={[...rows.map((r) => cells(r, labelOfRow(r))), ...(total ? [cells(total, tr.total)] : [])]}
        />
      }
    />
  );
}
