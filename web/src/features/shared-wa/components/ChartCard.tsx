// Chart card for reports and campaign charts: title, optional description, a "جدول" toggle (every chart has a table
// view), a CSV export link, and the Recharts conventions (thin marks, recessive grid, tokens, RTL axes).

import { ChartColumn, Download, Table2 } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import type { TooltipContentProps } from "recharts";

import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { wa } from "@/features/shared-wa/i18n";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

import "./viz.css";

interface ChartCardProps {
  title: string;
  description?: ReactNode;
  /** The chart (rendered inside a `.wa-viz` box of `height` px). */
  chart: ReactNode;
  /** The same data as a table. */
  table: ReactNode;
  /** `?format=csv` link; the browser downloads it. */
  csvHref?: string;
  height?: number;
  /** Extra controls in the header (a group-by select…). */
  controls?: ReactNode;
  /** Shown instead of chart/table (loading skeleton, unavailable card, empty state). */
  placeholder?: ReactNode;
  className?: string;
  testId?: string;
}

export function ChartCard({ title, description, chart, table, csvHref, height = 280, controls, placeholder, className, testId }: ChartCardProps) {
  const [asTable, setAsTable] = useState(false);
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} data-testid={testId} className={cn("wa-viz flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4", className)}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={titleId} className="text-title font-semibold">
            {title}
          </h2>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {controls}
          <Toggle
            size="sm"
            variant="outline"
            pressed={asTable}
            onPressedChange={setAsTable}
            aria-label={asTable ? wa.common.showChart : wa.common.showTable}
            data-testid="chart-table-toggle"
          >
            {asTable ? <ChartColumn aria-hidden /> : <Table2 aria-hidden />}
            {asTable ? wa.common.chart : wa.common.table}
          </Toggle>
          {csvHref ? (
            <Button asChild size="sm" variant="outline">
              <a href={csvHref} download data-testid="csv-link">
                <Download aria-hidden />
                {wa.common.csv}
              </a>
            </Button>
          ) : null}
        </div>
      </div>
      {placeholder ?? (asTable ? <div className="overflow-x-auto">{table}</div> : <div className="min-w-0" style={{ height }} dir="ltr">{chart}</div>)}
    </section>
  );
}

/** Chart wrapper outside a ChartCard (applies the viz tokens). */
export function VizBox({ children, height = 240, className }: { children: ReactNode; height?: number; className?: string }) {
  return (
    <div className={cn("wa-viz min-w-0", className)} style={{ height }} dir="ltr">
      {children}
    </div>
  );
}

type TipProps = Partial<TooltipContentProps<number | string, string>> & {
  labelFormatter?: (label: string | number | undefined) => ReactNode;
  valueFormatter?: (value: unknown) => ReactNode;
};

/** Tooltip in the app's surface/text tokens; the series colour only marks the swatch. */
export function ChartTooltip({ active, payload, label, labelFormatter, valueFormatter }: TipProps) {
  if (!active || !payload?.length) return null;
  return (
    <div dir="rtl" className="rounded-md border bg-popover px-3 py-2 text-meta text-popover-foreground shadow-pop">
      <p className="mb-1 font-semibold">{labelFormatter ? labelFormatter(label) : label}</p>
      <ul className="flex flex-col gap-0.5">
        {payload.map((p, i) => (
          <li key={i} className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 rounded-xs" style={{ background: p.color ?? (p as { fill?: string }).fill }} />
            <span className="text-muted-foreground">{p.name}</span>
            <span className="ms-auto font-semibold tabular">
              {valueFormatter ? valueFormatter(p.value) : typeof p.value === "number" ? formatNumber(p.value) : String(p.value ?? "")}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Simple data table for a chart's table view. */
export function DataTable({
  columns,
  rows,
  label,
  className,
}: {
  columns: { key: string; label: string; numeric?: boolean }[];
  rows: Record<string, ReactNode>[];
  label: string;
  className?: string;
}) {
  return (
    <table aria-label={label} className={cn("w-full border-collapse text-sm", className)}>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.key} scope="col" className="h-9 border-b bg-surface-2 px-3 text-start text-meta font-semibold whitespace-nowrap text-muted-foreground">
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} className="h-9 border-b last:border-0">
            {columns.map((c) => (
              <td key={c.key} className={cn("px-3 whitespace-nowrap", c.numeric && "tabular")}>
                {r[c.key]}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Legend (always present for two or more series): swatch beside text in the normal text colour. */
export function Legend({ items, className }: { items: { label: string; color: string }[]; className?: string }) {
  return (
    <ul className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted-foreground", className)}>
      {items.map((it) => (
        <li key={it.label} className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-xs" style={{ background: it.color }} />
          {it.label}
        </li>
      ))}
    </ul>
  );
}
