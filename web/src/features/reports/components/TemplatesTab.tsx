import { ChevronDown, Download } from "lucide-react";
import { Fragment, useState } from "react";

import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { reportCsvHref, useReport, type ReportParams } from "@/features/reports/api";
import { ReportPlaceholder } from "@/features/reports/components/charts";
import { tr } from "@/features/reports/i18n";
import { placeholderState, readTemplates } from "@/features/reports/model";
import { Panel, RelativeTime } from "@/features/shared-wa/components/form";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import { formatNumber, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

const TH = "h-9 border-b bg-surface-2 px-3 text-start text-meta font-semibold whitespace-nowrap text-muted-foreground";
const TD = "px-3 py-2 whitespace-nowrap";

/** القوالب: per template (sent, replied, reply rate, opt-outs, last use) with expandable variants. */
export function TemplatesTab({ period }: { period: ReportParams }) {
  const q = useReport("templates", period);
  const templates = readTemplates(q.data);
  const state = placeholderState(q, templates.length === 0);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Panel
      title={tr.templatesTitle}
      description={tr.templatesHint}
      testId="templates-card"
      bodyClassName={state ? undefined : "p-0 pt-2"}
      actions={
        <Button asChild size="sm" variant="outline">
          <a href={reportCsvHref("templates", period)} download data-testid="csv-link">
            <Download aria-hidden />
            {wa.common.csv}
          </a>
        </Button>
      }
    >
      {state ? (
        <ReportPlaceholder state={state} error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="overflow-x-auto">
          <table aria-label={tr.templatesTitle} className="w-full border-collapse text-sm">
            <thead>
              <tr>
                <th scope="col" className={TH}>
                  {tr.template}
                </th>
                <th scope="col" className={TH}>
                  {tr.purpose}
                </th>
                <th scope="col" className={TH}>
                  {tr.status}
                </th>
                <th scope="col" className={TH}>
                  {tr.sent}
                </th>
                <th scope="col" className={TH}>
                  {tr.replied}
                </th>
                <th scope="col" className={TH}>
                  {tr.replyRate}
                </th>
                <th scope="col" className={TH}>
                  {tr.optedOut}
                </th>
                <th scope="col" className={TH}>
                  {tr.lastUsed}
                </th>
              </tr>
            </thead>
            <tbody>
              {templates.map((t) => {
                const expanded = open.has(t.id);
                return (
                  <Fragment key={t.id}>
                    <tr className="border-b" data-testid="template-row">
                      <td className={TD}>
                        {t.variants.length ? (
                          <button
                            type="button"
                            onClick={() => toggle(t.id)}
                            aria-expanded={expanded}
                            aria-label={expanded ? tr.hideVariants(t.name) : tr.showVariants(t.name)}
                            className="inline-flex items-center gap-1.5 rounded-sm font-medium hover:text-brand focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                          >
                            <ChevronDown className={cn("size-4 transition-transform", expanded && "rotate-180")} aria-hidden />
                            <span dir="auto">{t.name}</span>
                            <span className="rounded-sm bg-surface-2 px-1.5 text-meta text-muted-foreground tabular">{formatNumber(t.variants.length)}</span>
                          </button>
                        ) : (
                          <span className="ps-5 font-medium" dir="auto">
                            {t.name}
                          </span>
                        )}
                      </td>
                      <td className={TD}>{labelOf(wa.purpose, t.purpose)}</td>
                      <td className={TD}>{t.active ? <StatusChip tone="ok" label={tr.active} /> : <StatusChip tone="neutral" label={tr.inactive} />}</td>
                      <td className={cn(TD, "tabular")}>{formatNumber(t.sent)}</td>
                      <td className={cn(TD, "tabular")}>{formatNumber(t.replied)}</td>
                      <td className={cn(TD, "tabular")}>{formatPercent(t.replyRate)}</td>
                      <td className={cn(TD, "tabular")}>{formatNumber(t.optedOut)}</td>
                      <td className={TD}>
                        <RelativeTime value={t.lastUsed} />
                      </td>
                    </tr>
                    {expanded
                      ? t.variants.map((v, i) => (
                          <tr key={`${t.id}-${i}`} className="border-b bg-surface-2/50 text-muted-foreground" data-testid="variant-row">
                            <td className={cn(TD, "ps-10")}>
                              <span dir="auto">{v.label}</span>
                            </td>
                            <td className={TD} />
                            <td className={TD} />
                            <td className={cn(TD, "tabular")}>{formatNumber(v.sent)}</td>
                            <td className={cn(TD, "tabular")}>{formatNumber(v.replied)}</td>
                            <td className={cn(TD, "tabular")}>{formatPercent(v.replyRate)}</td>
                            <td className={cn(TD, "tabular")}>{formatNumber(v.optedOut)}</td>
                            <td className={TD}>
                              <RelativeTime value={v.lastUsed} />
                            </td>
                          </tr>
                        ))
                      : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
