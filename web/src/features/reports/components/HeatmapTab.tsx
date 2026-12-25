import { Clock } from "lucide-react";
import { useRef, useState } from "react";

import { reportCsvHref, useReport, type ReportParams } from "@/features/reports/api";
import { ReportPlaceholder } from "@/features/reports/components/charts";
import { tr } from "@/features/reports/i18n";
import { heatLevel, hourLabel, placeholderState, readHeatmap, type HeatCellView, type HeatmapView } from "@/features/reports/model";
import { ChartCard, DataTable } from "@/features/shared-wa/components/ChartCard";
import { Panel } from "@/features/shared-wa/components/form";
import { SEQ } from "@/features/shared-wa/viz";
import { formatNumber, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

const HOURS = Array.from({ length: 24 }, (_, h) => h);

interface Tip {
  cell: HeatCellView;
  x: number;
  y: number;
}

/** 7 × 24 grid (rows Sunday → Saturday, hours 0–23 from the start edge) on the sequential blue ramp. */
function HeatGrid({ data }: { data: HeatmapView }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);

  // The tooltip lives outside the horizontal scroll box (which would clip it), positioned from the hovered cell.
  const show = (cell: HeatCellView, el: HTMLElement) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const b = wrap.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    setTip({ cell, x: r.left - b.left + r.width / 2, y: r.top - b.top });
  };

  return (
    <div className="flex h-full flex-col gap-3" dir="rtl">
      <div ref={wrapRef} className="relative min-w-0" onMouseLeave={() => setTip(null)}>
        <div
          className="overflow-x-auto pb-1"
          onScroll={() => setTip(null)}
          role="img"
          aria-label={tr.heatLabel(formatNumber(data.totalSent), formatPercent(data.rateTotal))}
        >
          <p aria-hidden className="mb-1 ps-[4.5rem] text-meta text-muted-foreground" data-testid="heat-axis-hour">
            {tr.hour} ({tr.riyadhTime})
          </p>
          <div className="grid min-w-[560px] gap-0.5" style={{ gridTemplateColumns: "4.5rem repeat(24, minmax(1.1rem, 1fr))" }} data-testid="heatmap-grid">
            <span aria-hidden className="text-meta font-medium text-muted-foreground" data-testid="heat-axis-day">
              {tr.weekday}
            </span>
            {HOURS.map((h) => (
              <span key={h} aria-hidden className="text-center text-[11px] text-muted-foreground tabular">
                {h % 3 === 0 ? String(h).padStart(2, "0") : ""}
              </span>
            ))}
            {data.cells.map((row, d) => (
              <div key={d} className="contents" data-testid="heat-row">
                <span className="flex items-center text-meta text-muted-foreground">{data.weekdays[d]}</span>
                {row.map((cell) => {
                  const level = heatLevel(cell, data.maxRate);
                  const muted = cell.sent > 0 && cell.sent < data.minN;
                  return (
                    <span
                      key={cell.hour}
                      data-testid="heat-cell"
                      data-weekday={cell.weekday}
                      data-hour={cell.hour}
                      data-level={level}
                      data-muted={muted || undefined}
                      onMouseEnter={(e) => show(cell, e.currentTarget)}
                      className={cn("h-6 rounded-[3px]", muted && "opacity-35")}
                      style={{ background: SEQ[level] }}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        {tip ? (
          <div
            role="tooltip"
            className="pointer-events-none absolute z-10 rounded-md border bg-popover px-3 py-2 text-meta whitespace-nowrap text-popover-foreground shadow-pop"
            style={{ left: tip.x, top: tip.y, transform: "translate(-50%, calc(-100% - 6px))" }}
            data-testid="heat-tooltip"
          >
            <p className="font-semibold">
              {data.weekdays[tip.cell.weekday]} · <span className="tabular">{hourLabel(tip.cell.hour)}</span>
            </p>
            <p className="tabular text-muted-foreground">
              {tip.cell.sent ? tr.cellTip(formatNumber(tip.cell.sent), formatNumber(tip.cell.replies), formatPercent(tip.cell.rate)) : tr.noSends}
            </p>
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted-foreground" data-testid="heat-legend">
        <span className="flex items-center gap-1.5">
          <span className="tabular">
            {tr.less} {formatPercent(0)}
          </span>
          <span className="flex gap-0.5" aria-hidden>
            {SEQ.slice(1).map((c) => (
              <span key={c} className="size-3 rounded-[2px]" style={{ background: c }} />
            ))}
          </span>
          <span className="tabular">
            {tr.more} {formatPercent(data.maxRate)}
          </span>
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-3 rounded-[2px]" style={{ background: SEQ[0] }} />
          {tr.noSends}
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-3 rounded-[2px] opacity-35" style={{ background: SEQ[4] }} />
          {tr.lowSample(data.minN)}
        </span>
      </div>
    </div>
  );
}

/** خريطة الردود: the heatmap (with a table view) and the best slots. */
export function HeatmapTab({ period }: { period: ReportParams }) {
  const q = useReport("reply-heatmap", period);
  const data = readHeatmap(q.data);
  const state = placeholderState(q, false);
  return (
    <div className="flex flex-col gap-4">
      <ChartCard
        title={tr.heatTitle}
        description={tr.heatDescription}
        csvHref={reportCsvHref("reply-heatmap", period)}
        height={250}
        testId="heatmap-card"
        placeholder={state ? <ReportPlaceholder state={state} error={q.error} onRetry={() => void q.refetch()} height={250} /> : undefined}
        chart={<HeatGrid data={data} />}
        table={
          <DataTable
            label={tr.heatTitle}
            columns={[{ key: "day", label: tr.weekday }, ...HOURS.map((h) => ({ key: `h${h}`, label: hourLabel(h), numeric: true }))]}
            rows={data.cells.map((row, d) => {
              const r: Record<string, string> = { day: data.weekdays[d] ?? "" };
              for (const c of row) r[`h${c.hour}`] = c.sent ? `${formatPercent(c.rate)} (${formatNumber(c.sent)})` : "—";
              return r;
            })}
          />
        }
      />
      {!state ? (
        <Panel title={tr.bestHours} description={tr.bestHoursHint(data.minN)} testId="best-hours">
          {data.best.length ? (
            <ol className="flex flex-col gap-2">
              {data.best.map((b, i) => (
                <li key={`${b.weekday}-${b.hour}`} className="flex flex-wrap items-center gap-3 text-sm" data-testid="best-hour">
                  <span className="flex size-6 items-center justify-center rounded-full bg-surface-2 text-meta font-semibold tabular">{i + 1}</span>
                  <Clock className="size-4 text-muted-foreground" aria-hidden />
                  <span className="font-medium">
                    {b.weekdayLabel} · <span className="tabular">{hourLabel(b.hour)}</span>
                  </span>
                  <span className="font-semibold tabular">{formatPercent(b.rate)}</span>
                  <span className="text-meta text-muted-foreground tabular">{tr.sendsN(formatNumber(b.n))}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-muted-foreground">{tr.noBestHours}</p>
          )}
        </Panel>
      ) : null}
    </div>
  );
}
