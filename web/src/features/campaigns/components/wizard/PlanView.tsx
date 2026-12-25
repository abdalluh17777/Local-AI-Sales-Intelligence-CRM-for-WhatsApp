import { CircleCheck } from "lucide-react";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { FilterChips, Stat } from "@/features/campaigns/components/bits";
import { ct } from "@/features/campaigns/i18n";
import { dayLabel, dayTick, hourLabel, hourTick, type PlanSummary } from "@/features/campaigns/model";
import { ChartCard, ChartTooltip, DataTable } from "@/features/shared-wa/components/ChartCard";
import { Panel } from "@/features/shared-wa/components/form";
import type { PlanOut, WaAccount } from "@/features/shared-wa/types";
import { BAR_RADIUS, GRID, RTL_X, RTL_Y, SERIES, countAxis } from "@/features/shared-wa/viz";
import { formatDateTime, formatNumber } from "@/lib/format";

const s = ct.schedule;

interface Bucket {
  key: string;
  label: string;
  tick: string;
  count: number;
}

function bucketsOf(plan: PlanOut, by: "hour" | "day"): Bucket[] {
  const raw = (by === "hour" ? plan.buckets.hours : plan.buckets.days) ?? [];
  return raw.map((b) => {
    const key = String(by === "hour" ? b.start : b.day);
    return {
      key,
      label: by === "hour" ? hourLabel(key) : dayLabel(key),
      tick: by === "hour" ? hourTick(key) : dayTick(key),
      count: Number(b.count) || 0,
    };
  });
}

/** Planned sends per hour (or per day) as thin bars, with a table view. */
export function PlanChart({ plan }: { plan: PlanOut }) {
  const [by, setBy] = useState<"hour" | "day">("hour");
  const rows = bucketsOf(plan, by);
  const axisLabel = by === "hour" ? s.hour : s.day;
  const ticks = new Map(rows.map((r) => [r.label, r.tick]));
  return (
    <ChartCard
      title={s.chartTitle}
      description={`${s.count} ${by === "hour" ? s.byHour : s.byDay} — ${s.tzHint}`}
      testId="plan-chart"
      controls={
        <FilterChips
          label={s.groupBy}
          value={by}
          onChange={(v) => setBy(v === "day" ? "day" : "hour")}
          options={[
            { value: "hour", label: s.byHour },
            { value: "day", label: s.byDay },
          ]}
        />
      }
      chart={
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 4, left: 8 }}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis
              dataKey="label"
              {...RTL_X}
              tickLine={false}
              minTickGap={12}
              interval="preserveStartEnd"
              tickFormatter={(v: string) => ticks.get(v) ?? v}
            />
            <YAxis {...RTL_Y} {...countAxis(Math.max(0, ...rows.map((r) => Number(r.count) || 0)))} tickLine={false} axisLine={false} width={36} />
            <Tooltip cursor={{ fill: "var(--surface-2)" }} content={<ChartTooltip />} />
            <Bar dataKey="count" name={s.count} fill={SERIES[0]} radius={BAR_RADIUS} maxBarSize={24} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      }
      table={
        <DataTable
          label={s.chartTitle}
          columns={[
            { key: "label", label: axisLabel },
            { key: "count", label: s.count, numeric: true },
          ]}
          rows={rows.map((r) => ({ label: r.label, count: formatNumber(r.count) }))}
        />
      }
    />
  );
}

/** Capacity verdict: planned vs capacity, first/last send, per-account counts. */
export function PlanVerdict({
  plan,
  summary,
  accounts,
}: {
  plan?: PlanOut | null;
  summary?: PlanSummary | null;
  accounts: WaAccount[];
}) {
  const planned = plan?.planned ?? summary?.planned ?? 0;
  const capacity = plan?.capacity ?? summary?.capacity ?? 0;
  const first = plan?.first_send_at ?? summary?.first_send_at;
  const last = plan?.last_send_at ?? summary?.last_send_at;
  const labelOfAccount = (id: string) => accounts.find((a) => a.id === id)?.label ?? id;
  return (
    <Panel
      title={s.verdict}
      testId="plan-verdict"
      actions={
        <span className="inline-flex items-center gap-1 text-sm font-medium text-ok">
          <CircleCheck className="size-4" aria-hidden />
          {s.fits}
        </span>
      }
    >
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label={s.planned} value={formatNumber(planned)} testId="plan-planned" />
        <Stat label={s.capacity} value={formatNumber(capacity)} testId="plan-capacity" />
        <Stat label={s.firstSend} value={<span className="text-sm">{formatDateTime(first)}</span>} />
        <Stat label={s.lastSend} value={<span className="text-sm">{formatDateTime(last)}</span>} />
      </div>
      {plan?.accounts?.length ? (
        <div className="mt-3">
          <h3 className="mb-1 text-sm font-semibold text-muted-foreground">{s.perAccount}</h3>
          <ul className="flex flex-wrap gap-2">
            {plan.accounts.map((a) => (
              <li key={String(a.id)} className="rounded-sm border px-2 py-1 text-sm">
                <bdi dir="ltr">{labelOfAccount(String(a.id))}</bdi>: <span className="font-semibold tabular">{formatNumber(Number(a.count) || 0)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {!plan && summary ? <p className="mt-3 text-meta text-muted-foreground">{s.savedPlan}</p> : null}
    </Panel>
  );
}
