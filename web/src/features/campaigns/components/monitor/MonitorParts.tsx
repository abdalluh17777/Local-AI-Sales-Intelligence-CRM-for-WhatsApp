import { Clock3, ExternalLink, PauseCircle } from "lucide-react";
import { Link } from "react-router";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { Ltr } from "@/components/Ltr";
import { type MonitorAccount, type MonitorLog, type MonitorNextSend, type MonitorPoint } from "@/features/campaigns/api";
import { ct } from "@/features/campaigns/i18n";
import { count, hourLabel, hourTick, PROGRESS_STATUSES, sentCount, type Counts } from "@/features/campaigns/model";
import { ChartCard, ChartTooltip, DataTable, Legend } from "@/features/shared-wa/components/ChartCard";
import { MessageTicks, RecipientStatusChip, WaStatusDot } from "@/features/shared-wa/components/chips";
import { Panel } from "@/features/shared-wa/components/form";
import { labelOf, RECIPIENT_STATUS_TONE, wa } from "@/features/shared-wa/i18n";
import { BAR_RADIUS, GRID, RTL_X, RTL_Y, SERIES, countAxis } from "@/features/shared-wa/viz";
import { formatDateTime, formatNumber, formatPercent, formatTime } from "@/lib/format";
import type { Tone } from "@/lib/status";
import { cn } from "@/lib/utils";

const m = ct.monitor;

const FILL: Record<Tone, string> = { ok: "bg-ok", info: "bg-info", warn: "bg-warn", bad: "bg-bad", neutral: "bg-faint" };

/** One bar per recipient status (label + number + share; the status tone only fills the bar). */
export function ProgressBars({ counts }: { counts: Counts }) {
  const total = count(counts, "total") || PROGRESS_STATUSES.reduce((s, k) => s + count(counts, k), 0);
  const active = total - count(counts, "excluded");
  const sent = sentCount(counts);
  const rows = PROGRESS_STATUSES.filter((k) => count(counts, k) > 0);
  return (
    <Panel
      title={m.progress}
      testId="progress"
      actions={
        <span className="text-sm font-semibold tabular" data-testid="progress-total-sent">
          {wa.recipientStatus.sent} {m.progressOf(sent, active).replace(/\d+/g, (d) => formatNumber(Number(d)))}
        </span>
      }
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{ct.audience.emptyRecipients}</p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {rows.map((k) => {
            const n = count(counts, k);
            const share = total ? n / total : 0;
            const label = labelOf(wa.recipientStatus, k);
            return (
              <li key={k} data-status={k} className="grid grid-cols-[7.5rem_minmax(0,1fr)_4.5rem] items-center gap-3 text-sm">
                <RecipientStatusChip status={k} className="justify-self-start" />
                <div
                  role="progressbar"
                  aria-label={label}
                  aria-valuemin={0}
                  aria-valuemax={total}
                  aria-valuenow={n}
                  aria-valuetext={`${formatNumber(n)} (${formatPercent(share)})`}
                  className="h-2 overflow-hidden rounded-full bg-surface-2"
                >
                  <div className={cn("h-full rounded-full", FILL[RECIPIENT_STATUS_TONE[k] ?? "neutral"])} style={{ width: `${Math.max(share * 100, n ? 2 : 0)}%` }} />
                </div>
                <span className="text-end tabular">
                  <span className="font-semibold" data-testid={`progress-${k}`}>
                    {formatNumber(n)}
                  </span>{" "}
                  <span className="text-meta text-muted-foreground">{formatPercent(share)}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

/** Planned vs sent per hour: two thin grouped bars, legend, table view. */
export function TimelineChart({ points }: { points: MonitorPoint[] }) {
  const rows = points.map((p) => ({ label: hourLabel(p.hour), tick: hourTick(p.hour), planned: p.planned, sent: p.sent }));
  const ticks = new Map(rows.map((r) => [r.label, r.tick]));
  const legend = [
    { label: m.planned, color: SERIES[0] },
    { label: m.sent, color: SERIES[1] },
  ];
  return (
    <ChartCard
      title={m.timeline}
      description={m.timelineHint}
      testId="timeline-chart"
      placeholder={rows.length ? undefined : <p className="text-sm text-muted-foreground">{m.noTimeline}</p>}
      controls={<Legend items={legend} />}
      chart={
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 4, left: 8 }} barGap={2} barCategoryGap="20%">
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis
              dataKey="label"
              {...RTL_X}
              tickLine={false}
              minTickGap={12}
              interval="preserveStartEnd"
              tickFormatter={(v: string) => ticks.get(v) ?? v}
            />
            <YAxis {...RTL_Y} {...countAxis(Math.max(0, ...rows.flatMap((r) => [Number(r.planned) || 0, Number(r.sent) || 0])))} tickLine={false} axisLine={false} width={36} />
            <Tooltip cursor={{ fill: "var(--surface-2)" }} content={<ChartTooltip />} />
            <Bar dataKey="planned" name={m.planned} fill={SERIES[0]} radius={BAR_RADIUS} maxBarSize={16} isAnimationActive={false} />
            <Bar dataKey="sent" name={m.sent} fill={SERIES[1]} radius={BAR_RADIUS} maxBarSize={16} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      }
      table={
        <DataTable
          label={m.timeline}
          columns={[
            { key: "label", label: m.hour },
            { key: "planned", label: m.planned, numeric: true },
            { key: "sent", label: m.sent, numeric: true },
          ]}
          rows={rows.map((r) => ({ label: r.label, planned: formatNumber(r.planned), sent: formatNumber(r.sent) }))}
        />
      }
    />
  );
}

export function NextSends({ items, accounts }: { items: MonitorNextSend[]; accounts: MonitorAccount[] }) {
  const label = (id: string | null) => accounts.find((a) => a.id === id)?.label ?? id ?? "—";
  return (
    <Panel title={m.nextSends} testId="next-sends">
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{m.noNextSends}</p>
      ) : (
        <ol className="flex flex-col">
          {items.map((s) => (
            <li key={s.scheduled_send_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 text-sm last:border-0">
              <span className="inline-flex items-center gap-1 font-medium tabular">
                <Clock3 className="size-4 text-muted-foreground" aria-hidden />
                {formatDateTime(s.send_at)}
              </span>
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {s.company_name ?? "—"}
              </span>
              <span className="text-meta text-muted-foreground">
                <Ltr>{label(s.wa_account_id)}</Ltr>
              </span>
              {s.status === "held" ? (
                <span
                  className="inline-flex items-center gap-1 rounded-sm bg-bad-soft px-1.5 text-meta font-medium text-bad"
                  title={m.heldHint}
                  data-testid="held-chip"
                >
                  <PauseCircle className="size-3.5" aria-hidden />
                  {m.held}
                </span>
              ) : null}
              {s.overdue && s.status !== "held" ? <span className="rounded-sm bg-warn-soft px-1.5 text-meta text-warn">{m.overdue}</span> : null}
              {s.attempts ? <span className="text-meta text-muted-foreground tabular">{m.attempts(s.attempts)}</span> : null}
              {s.last_error && s.status !== "held" ? (
                <span className="w-full text-meta text-bad" dir="auto">
                  {ct.reasons[s.last_error] ?? s.last_error}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

export function AccountsPanel({ accounts }: { accounts: MonitorAccount[] }) {
  return (
    <Panel title={m.accounts} testId="monitor-accounts">
      <ul className="flex flex-col gap-2">
        {accounts.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-sm" data-account={a.id}>
            <span className="font-medium">
              <Ltr>{a.label}</Ltr>
            </span>
            <WaStatusDot status={a.status} />
            <span className="ms-auto text-meta text-muted-foreground tabular">
              {m.sendsToday} {formatNumber(a.sends_today)} / {formatNumber(a.cap_today)}
            </span>
            {a.consecutive_failures ? <span className="w-full text-meta text-bad tabular">{m.failures(a.consecutive_failures)}</span> : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function LogList({ items }: { items: MonitorLog[] }) {
  return (
    <Panel title={m.log} testId="monitor-log">
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{m.noLog}</p>
      ) : (
        <ol className="flex flex-col">
          {items.map((it) => (
            <li key={it.message_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 text-sm last:border-0" data-message={it.message_id}>
              <time dateTime={it.at} title={formatDateTime(it.at)} className="text-meta text-muted-foreground tabular">
                {formatTime(it.at)}
              </time>
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {it.company_name ?? "—"}
              </span>
              <span className="inline-flex items-center gap-1 text-meta">
                <MessageTicks status={it.status} error={it.error} />
                {labelOf(wa.messageStatus, it.status)}
              </span>
              {it.conversation_id ? (
                <Link to={`/inbox/${encodeURIComponent(it.conversation_id)}`} className="inline-flex items-center gap-1 text-meta text-brand hover:underline">
                  <ExternalLink className="size-3.5" aria-hidden />
                  {m.openConversation}
                </Link>
              ) : null}
              {it.error ? (
                <span className="w-full text-meta text-bad" dir="auto">
                  {it.error}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
