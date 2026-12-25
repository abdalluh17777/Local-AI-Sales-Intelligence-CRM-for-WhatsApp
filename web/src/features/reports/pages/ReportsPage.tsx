import { useSearchParams } from "react-router";

import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ActivityTab } from "@/features/reports/components/ActivityTab";
import { CampaignsTab } from "@/features/reports/components/CampaignsTab";
import { FunnelTab } from "@/features/reports/components/FunnelTab";
import { HeatmapTab } from "@/features/reports/components/HeatmapTab";
import { OverviewSection } from "@/features/reports/components/OverviewSection";
import { PipelineTab } from "@/features/reports/components/PipelineTab";
import { ResponseTimesTab } from "@/features/reports/components/ResponseTimesTab";
import { TemplatesTab } from "@/features/reports/components/TemplatesTab";
import { tr } from "@/features/reports/i18n";
import { asRange, asTab, periodParams, RANGES, TAB_KEYS, type Range } from "@/features/reports/model";
import { formatDate } from "@/lib/format";
import { ar } from "@/lib/i18n/ar";
import { useNow } from "@/lib/hooks";

const s = ar.screens.reports;

/** /reports — KPI overview for the chosen range and one tab per report (`?range=` and `?tab=` in the URL). */
export default function ReportsPage() {
  const [params, setParams] = useSearchParams();
  const range = asRange(params.get("range"));
  const tab = asTab(params.get("tab"));
  // Re-evaluated every 10 minutes so the period follows the Riyadh day; the query keys stay stable in between.
  const now = useNow(600_000);
  const period = periodParams(range, now);

  const setParam = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        className="mb-0"
        title={s.title}
        description={
          <>
            {s.description}
            <span className="ms-2 text-meta text-faint tabular">{tr.periodOf(formatDate(period.from), formatDate(period.to))}</span>
          </>
        }
        actions={
          <div role="group" aria-label={tr.range} className="inline-flex rounded-md border bg-card p-0.5" data-testid="range-select">
            {RANGES.map((r: Range) => (
              <Button
                key={r}
                type="button"
                size="sm"
                variant={r === range ? "default" : "ghost"}
                aria-pressed={r === range}
                className="h-7"
                onClick={() => setParam("range", r === "30d" ? null : r)}
              >
                {tr.ranges[r]}
              </Button>
            ))}
          </div>
        }
      />
      <OverviewSection range={range} />
      <Tabs value={tab} onValueChange={(v) => setParam("tab", v === "funnel" ? null : v)} className="gap-4">
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
          <TabsList variant="line" aria-label={tr.tabsLabel} className="h-10 w-max">
            {TAB_KEYS.map((k) => (
              <TabsTrigger key={k} value={k} className="px-3" data-testid={`reports-tab-${k}`}>
                {tr.tabs[k]}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="funnel">
          <FunnelTab period={period} />
        </TabsContent>
        <TabsContent value="heatmap">
          <HeatmapTab period={period} />
        </TabsContent>
        <TabsContent value="campaigns">
          <CampaignsTab period={period} />
        </TabsContent>
        <TabsContent value="templates">
          <TemplatesTab period={period} />
        </TabsContent>
        <TabsContent value="activity">
          <ActivityTab period={period} />
        </TabsContent>
        <TabsContent value="pipeline">
          <PipelineTab period={period} />
        </TabsContent>
        <TabsContent value="responses">
          <ResponseTimesTab period={period} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
