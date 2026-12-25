// Chart pieces shared by the report tabs: the card placeholder (loading / unavailable / error / empty) and two
// Recharts bar charts that follow the viz rules (one value axis, bars <= 24 px with a 4 px rounded data end,
// recessive hairline grid, legend for >= 2 series, fixed categorical order, tooltip on hover, RTL axes).

import { Inbox } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Rectangle, ResponsiveContainer, Tooltip, XAxis, YAxis, type BarShapeProps } from "recharts";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Skeleton } from "@/components/ui/skeleton";
import { tr } from "@/features/reports/i18n";
import { shortLabel, type PlaceholderState } from "@/features/reports/model";
import { ChartTooltip, Legend } from "@/features/shared-wa/components/ChartCard";
import { UnavailableCard } from "@/features/shared-wa/components/form";
import { BAR_RADIUS, BAR_RADIUS_H, GRID, RTL_X, RTL_Y, SERIES } from "@/features/shared-wa/viz";
import { formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";

/** What a report card shows instead of its chart: skeleton after 150 ms, «التقرير غير متاح بعد», error, empty. */
export function ReportPlaceholder({ state, error, onRetry, height = 240 }: { state: PlaceholderState; error?: unknown; onRetry?: () => void; height?: number }) {
  const showSkeleton = useDelayedFlag(state === "loading");
  if (state === "loading") return showSkeleton ? <Skeleton className="w-full" style={{ height }} /> : <div style={{ height }} />;
  if (state === "unavailable") return <UnavailableCard />;
  if (state === "error") return <ErrorState error={error} onRetry={onRetry} />;
  if (state === "empty") return <EmptyState compact icon={Inbox} title={tr.empty} description={tr.emptyHint} />;
  return null;
}

const AXIS_TICK = { fontSize: 12 };
const fmt = (v: unknown) => (typeof v === "number" ? formatNumber(v) : typeof v === "string" ? v : "");

interface HBarsProps {
  data: { label: string; value: number }[];
  /** Series name (tooltip). */
  name: string;
  format?: (v: number) => string;
  labelWidth?: number;
}

/** One series of horizontal bars growing from the start (right) edge; categories on the right. */
export function HBars({ data, name, format = formatNumber, labelWidth = 150 }: HBarsProps) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 4, bottom: 4, left: 8 }} barCategoryGap="22%">
        <CartesianGrid horizontal={false} vertical={false} />
        <XAxis type="number" {...RTL_X} tick={AXIS_TICK} tickFormatter={(v: number) => format(v)} axisLine={false} tickLine={false} />
        <YAxis
          type="category"
          dataKey="label"
          {...RTL_Y}
          width={labelWidth}
          tick={AXIS_TICK}
          tickFormatter={(v: string) => shortLabel(v)}
          axisLine={false}
          tickLine={false}
          interval={0}
        />
        <Tooltip
          cursor={{ fill: "var(--surface-2)" }}
          content={(p) => <ChartTooltip active={p.active} payload={p.payload} label={p.label} valueFormatter={(v) => (typeof v === "number" ? format(v) : fmt(v))} />}
        />
        <Bar dataKey="value" name={name} fill={SERIES[0]} radius={BAR_RADIUS_H} maxBarSize={24} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}

interface VBarsProps {
  data: Record<string, string | number | null>[];
  categoryKey: string;
  /** In fixed categorical order (never more than 4). */
  series: { key: string; name: string }[];
  stacked?: boolean;
  format?: (v: number) => string;
  categoryFormat?: (v: string) => string;
  /** Full category label in the tooltip (default: the raw value). */
  tooltipLabel?: (v: string) => string;
  yWidth?: number;
}

/** Vertical bars (grouped or stacked); categories flow from the start (right) edge, the value axis on the right. */
export function VBars({ data, categoryKey, series, stacked, format = formatNumber, categoryFormat = (v) => shortLabel(v, 14), tooltipLabel = (v) => v, yWidth = 56 }: VBarsProps) {
  const shown = series.slice(0, SERIES.length);
  // Stacked: only the topmost non-zero segment of each bar gets the rounded data end.
  const topKey = (row: unknown): string | null => {
    const r = row && typeof row === "object" ? (row as Record<string, unknown>) : {};
    let top: string | null = null;
    for (const s of shown) {
      const v = r[s.key];
      if (typeof v === "number" && v > 0) top = s.key;
    }
    return top;
  };
  const stackedShape = (key: string) =>
    function StackedSegment(p: BarShapeProps) {
      return (
        <Rectangle
          x={p.x}
          y={p.y}
          width={p.width}
          height={p.height}
          fill={p.fill}
          stroke={p.stroke}
          strokeWidth={p.strokeWidth}
          radius={topKey(p.payload) === key ? BAR_RADIUS : 0}
        />
      );
    };
  return (
    <div className="flex h-full flex-col gap-2">
      {shown.length > 1 ? (
        <div dir="rtl">
          <Legend items={shown.map((s, i) => ({ label: s.name, color: SERIES[i] ?? SERIES[0] }))} />
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 4, bottom: 4, left: 4 }} barCategoryGap="24%" barGap={2}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey={categoryKey} {...RTL_X} tick={AXIS_TICK} tickFormatter={(v: string) => categoryFormat(String(v))} axisLine={false} tickLine={false} interval={data.length <= 8 ? 0 : "preserveStartEnd"} />
            <YAxis {...RTL_Y} width={yWidth} tick={AXIS_TICK} tickFormatter={(v: number) => format(v)} axisLine={false} tickLine={false} allowDecimals={false} />
            <Tooltip
              cursor={{ fill: "var(--surface-2)" }}
              content={(p) => (
                <ChartTooltip
                  active={p.active}
                  payload={p.payload}
                  label={p.label}
                  labelFormatter={(l) => tooltipLabel(typeof l === "string" || typeof l === "number" ? String(l) : "")}
                  valueFormatter={(v) => (typeof v === "number" ? format(v) : fmt(v))}
                />
              )}
            />
            {shown.map((s, i) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.name}
                fill={SERIES[i] ?? SERIES[0]}
                stackId={stacked ? "stack" : undefined}
                stroke={stacked ? "var(--surface)" : undefined}
                strokeWidth={stacked ? 1 : 0}
                radius={stacked ? undefined : BAR_RADIUS}
                shape={stacked ? stackedShape(s.key) : undefined}
                maxBarSize={24}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
