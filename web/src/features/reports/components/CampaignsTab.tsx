import { Link } from "react-router";

import { reportCsvHref, useReport, type ReportParams } from "@/features/reports/api";
import { HBars, ReportPlaceholder } from "@/features/reports/components/charts";
import { tr } from "@/features/reports/i18n";
import { formatMinutes, placeholderState, readCampaigns } from "@/features/reports/model";
import { ChartCard, DataTable } from "@/features/shared-wa/components/ChartCard";
import { CampaignStatusChip } from "@/features/shared-wa/components/chips";
import { Panel } from "@/features/shared-wa/components/form";
import { formatNumber, formatPercent } from "@/lib/format";

/** الحملات: reply rate per campaign (chart) and the comparison table. */
export function CampaignsTab({ period }: { period: ReportParams }) {
  const q = useReport("campaigns", period);
  const campaigns = readCampaigns(q.data);
  const state = placeholderState(q, campaigns.length === 0);
  const csv = reportCsvHref("campaigns", period);
  const chartData = campaigns.map((c) => ({ label: c.name, value: c.replyRate ?? 0 }));

  return (
    <div className="flex flex-col gap-4">
      <ChartCard
        title={tr.campaignsChart}
        description={tr.campaignsChartHint}
        csvHref={csv}
        height={Math.max(200, campaigns.length * 40 + 40)}
        testId="campaigns-card"
        placeholder={state ? <ReportPlaceholder state={state} error={q.error} onRetry={() => void q.refetch()} /> : undefined}
        chart={<HBars data={chartData} name={tr.replyRate} format={formatPercent} />}
        table={
          <DataTable
            label={tr.campaignsChart}
            columns={[
              { key: "name", label: tr.campaign },
              { key: "sent", label: tr.sent, numeric: true },
              { key: "replied", label: tr.replied, numeric: true },
              { key: "rate", label: tr.replyRate, numeric: true },
            ]}
            rows={campaigns.map((c) => ({
              name: <span dir="auto">{c.name}</span>,
              sent: formatNumber(c.sent),
              replied: formatNumber(c.replied),
              rate: formatPercent(c.replyRate),
            }))}
          />
        }
      />
      {!state ? (
        <Panel title={tr.campaignsTitle} testId="campaigns-table" bodyClassName="p-0 pt-2">
          <div className="overflow-x-auto">
            <DataTable
              label={tr.campaignsTitle}
              columns={[
                { key: "name", label: tr.campaign },
                { key: "status", label: tr.status },
                { key: "recipients", label: tr.recipients, numeric: true },
                { key: "sent", label: tr.sent, numeric: true },
                { key: "delivered", label: tr.delivered, numeric: true },
                { key: "read", label: tr.read, numeric: true },
                { key: "replied", label: tr.replied, numeric: true },
                { key: "replyRate", label: tr.replyRate, numeric: true },
                { key: "optOutRate", label: tr.optOutRate, numeric: true },
                { key: "best", label: tr.bestVariant },
                { key: "firstReply", label: tr.avgFirstReply },
              ]}
              rows={campaigns.map((c) => ({
                name: c.id ? (
                  <Link to={`/campaigns/${encodeURIComponent(c.id)}`} className="font-medium text-brand hover:underline" dir="auto">
                    {c.name}
                  </Link>
                ) : (
                  <span dir="auto">{c.name}</span>
                ),
                status: <CampaignStatusChip status={c.status} />,
                recipients: formatNumber(c.recipients),
                sent: formatNumber(c.sent),
                delivered: formatNumber(c.delivered),
                read: formatNumber(c.read),
                replied: formatNumber(c.replied),
                replyRate: formatPercent(c.replyRate),
                optOutRate: formatPercent(c.optOutRate),
                best: c.best ? (
                  <span>
                    <span dir="auto">{c.best.label}</span> <span className="text-muted-foreground tabular">({formatPercent(c.best.replyRate)})</span>
                  </span>
                ) : (
                  "—"
                ),
                firstReply: formatMinutes(c.avgFirstReply),
              }))}
            />
          </div>
        </Panel>
      ) : null}
    </div>
  );
}
